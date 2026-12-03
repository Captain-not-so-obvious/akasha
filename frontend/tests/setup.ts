import '@testing-library/jest-dom';
import { afterEach } from 'vitest';
import { clearClientCache } from '../src/lib/clientCache';

afterEach(() => {
  clearClientCache();
});
