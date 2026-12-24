import { fileURLToPath } from 'node:url';

const fromRoot = (path: string): string =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url));

export const ENV_FILE = fromRoot('.env');
export const DATASET_DIR = fromRoot('data/raw/twiggy_genie_v1');
export const RESULTS_DIR = fromRoot('evals/results');
