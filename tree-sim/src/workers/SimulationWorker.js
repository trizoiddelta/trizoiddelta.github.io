/**
 * MODULE 08 — src/workers/SimulationWorker.js
 *
 * All heavy simulation passes (GrowthEngine + ClimateEngine + PhenologySystem)
 * run in this dedicated Web Worker. The main thread only renders.
 *
 * Communication protocol:
 *   Main → Worker:  { type: 'INIT', payload: { genome, climateConfig, seed } }
 *                   { type: 'STEP', payload: { years: n } }
 *                   { type: 'INJECT_STRESS', payload: { year, type, severity, note } }
 *                   { type: 'SET_YEAR', payload: { year, doy, timeOfDay } }
 *                   { type: 'GET_STATE' }
 *                   { type: 'EXPORT_GENOME' }
 *
 *   Worker → Main:  { type: 'READY' }
 *                   { type: 'STEP_COMPLETE', payload: { branchGeo, leafGeo, stats, phenoState } }
 *                   { type: 'STATE', payload: { snapshot } }
 *                   { type: 'GENOME', payload: { json } }
 *                   { type: 'ERROR', payload: { message, stack } }
 *
 * Geometry is transferred as transferable ArrayBuffers — zero-copy.
 */

import { TreeGenome } from '../core/TreeGenome.js';
import { ClimateEngine } from '../simulation/ClimateEngine.js';
import { GrowthEngine } from '../simulation/GrowthEngine.js';
import { PhenologySystem } from '../simulation/PhenologySystem.js';
import { MorphologyBuilder } from '../geometry/MorphologyBuilder.js';

// ---------------------------------------------------------------------------
// Worker state (module-level — persists across messages)
// ---------------------------------------------------------------------------

let genome = null;
let climate = null;
let growth = null;
let phenology = null;
let morphology = null;

let currentYear = 0;
let currentDOY = 172;
let currentTOD = 0.5;

// ---------------------------------------------------------------------------
// Message handler
// ---------------------------------------------------------------------------

self.onmessage = function(event) {
  const { type, payload } = event.data;

  try {
    switch (type) {
      case 'INIT':        handleInit(payload);        break;
      case 'STEP':        handleStep(payload);        break;
      case 'INJECT_STRESS': handleInjectStress(payload); break;
      case 'SET_YEAR':    handleSetYear(payload);    break;
      case 'GET_STATE':   handleGetState();          break;
      case 'EXPORT_GENOME': handleExportGenome();   break;
      case 'SET_DOY':     handleSetDOY(payload);    break;
      default:
        self.postMessage({ type: 'ERROR', payload: { message: `Unknown message type: "${type}"` } });
    }
  } catch (err) {
    self.postMessage({
      type: 'ERROR',
      payload: {
        message: err.message,
        stack: err.stack,
      }
    });
  }
};

// ---------------------------------------------------------------------------
// HANDLERS
// ---------------------------------------------------------------------------

function handleInit(payload) {
  const { genomeData, climateConfig, seed } = payload;

  // Reconstruct genome from plain object
  genome = TreeGenome.fromJSON(genomeData);

  // Build climate record for full simulation span
  climate = new ClimateEngine({
    seed,
    latitude_deg:  climateConfig.latitude_deg  ?? 45,
    meanRainfallMM: climateConfig.meanRainfallMM ?? 700,
    meanTempC:     climateConfig.meanTempC     ?? 10,
    soilRichness:  climateConfig.soilRichness  ?? 0.6,
    windDir:       climateConfig.windDir       ?? [1, 0],
    windSpeedMS:   climateConfig.windSpeedMS   ?? 3.5,
    maxYears:      500,
  });

  // Build growth engine
  growth = new GrowthEngine(genome, climate, seed);

  // Build phenology system
  phenology = new PhenologySystem(genome, climate);

  // Build morphology builder
  morphology = new MorphologyBuilder(genome);

  currentYear = 0;
  currentDOY = 172;

  self.postMessage({ type: 'READY' });
}

function handleStep(payload) {
  if (!growth) throw new Error('Not initialized. Send INIT first.');

  const years = payload.years ?? 1;

  // Advance simulation
  growth.stepYear(years);
  currentYear = growth.currentYear;

  // Rebuild geometry
  const branchGeo = morphology.buildBranchGeometry(growth, 0);

  // Get phenological state for current DOY
  const phenoState = phenology.getState(currentYear, currentDOY, currentTOD);

  // Build leaf geometry
  const leafMeshGeo = morphology.buildLeafMesh();
  const leafInstGeo = morphology.buildLeafGeometry(growth, phenoState);

  // Compute stats
  const stats = {
    year: currentYear,
    dbhCM: growth.dbhCM,
    heightM: growth.heightM,
    canopySpreadM: growth.canopySpreadM,
    totalLeafAreaM2: growth.totalLeafArea,
    biomassKg: growth.totalBiomassKg,
    branchCount: growth.branchCount,
    lai: phenoState.laiNorm * 6, // approximate LAI in m²/m²
    phase: phenoState.phaseName,
  };

  // Transfer buffers zero-copy
  const transferables = [
    branchGeo.vertices.buffer,
    branchGeo.indices.buffer,
    leafMeshGeo.vertices.buffer,
    leafMeshGeo.indices.buffer,
    leafInstGeo.instanceData.buffer,
    leafInstGeo.instanceColour.buffer,
  ];

  self.postMessage({
    type: 'STEP_COMPLETE',
    payload: {
      branchGeo: {
        vertices: branchGeo.vertices,
        indices: branchGeo.indices,
        vertCount: branchGeo.vertCount,
        indexCount: branchGeo.indexCount,
      },
      leafMeshGeo: {
        vertices: leafMeshGeo.vertices,
        indices: leafMeshGeo.indices,
        vertCount: leafMeshGeo.vertCount,
        indexCount: leafMeshGeo.indexCount,
      },
      leafInstGeo: {
        instanceData: leafInstGeo.instanceData,
        instanceColour: leafInstGeo.instanceColour,
        instanceCount: leafInstGeo.instanceCount,
      },
      phenoState: {
        phase: phenoState.phase,
        phaseName: phenoState.phaseName,
        laiNorm: phenoState.laiNorm,
        leafColour: phenoState.leafColour,
        abscissionRate: phenoState.abscissionRate,
        dayLength: phenoState.dayLength,
      },
      stats,
    },
  }, transferables);
}

function handleInjectStress(payload) {
  if (!climate) throw new Error('Not initialized.');
  const { year, type, severity, note } = payload;
  climate.injectStress(year, type, severity, note);
  self.postMessage({ type: 'STRESS_INJECTED', payload: { year, type, severity } });
}

function handleSetYear(payload) {
  // Scrub to a specific year (advance if needed, reset if before current)
  if (!growth) throw new Error('Not initialized.');

  const targetYear = payload.year;
  currentDOY = payload.doy ?? 172;
  currentTOD = payload.timeOfDay ?? 0.5;

  if (targetYear > currentYear) {
    // Advance to target year
    const yearsToStep = targetYear - currentYear;
    growth.stepYear(yearsToStep);
    currentYear = growth.currentYear;
  }
  // Note: going backward requires full reset — not supported in this implementation
  // (would require checkpointing)

  // Emit new geometry for this year/doy
  handleStep({ years: 0 }); // 0 years = just rebuild geometry at current state
}

function handleSetDOY(payload) {
  if (!phenology || !growth) throw new Error('Not initialized.');

  currentDOY = payload.doy;
  currentTOD = payload.timeOfDay ?? 0.5;

  // Rebuild leaf geometry for new phenological state
  const phenoState = phenology.getState(currentYear, currentDOY, currentTOD);
  const leafMeshGeo = morphology.buildLeafMesh();
  const leafInstGeo = morphology.buildLeafGeometry(growth, phenoState);

  const transferables = [
    leafMeshGeo.vertices.buffer,
    leafMeshGeo.indices.buffer,
    leafInstGeo.instanceData.buffer,
    leafInstGeo.instanceColour.buffer,
  ];

  self.postMessage({
    type: 'DOY_UPDATE',
    payload: {
      leafMeshGeo: {
        vertices: leafMeshGeo.vertices,
        indices: leafMeshGeo.indices,
        vertCount: leafMeshGeo.vertCount,
        indexCount: leafMeshGeo.indexCount,
      },
      leafInstGeo: {
        instanceData: leafInstGeo.instanceData,
        instanceColour: leafInstGeo.instanceColour,
        instanceCount: leafInstGeo.instanceCount,
      },
      phenoState: {
        phase: phenoState.phase,
        phaseName: phenoState.phaseName,
        laiNorm: phenoState.laiNorm,
        leafColour: phenoState.leafColour,
        abscissionRate: phenoState.abscissionRate,
        dayLength: phenoState.dayLength,
      },
    },
  }, transferables);
}

function handleGetState() {
  if (!growth) throw new Error('Not initialized.');
  const snapshot = growth.getState();
  const climateSnap = climate.serialize();
  self.postMessage({
    type: 'STATE',
    payload: { snapshot, climateSnapshot: climateSnap },
  });
}

function handleExportGenome() {
  if (!genome) throw new Error('Not initialized.');
  self.postMessage({
    type: 'GENOME',
    payload: { json: genome.toJSON() },
  });
}
