import { parentPort, workerData } from 'node:worker_threads';
import { matchBom } from '@kept/shared';

const { lines, inventory } = workerData as {
  lines: Parameters<typeof matchBom>[0];
  inventory: Parameters<typeof matchBom>[1];
};
parentPort?.postMessage(matchBom(lines, inventory));
