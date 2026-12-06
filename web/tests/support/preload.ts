// Preloaded for every test file (bunfig.toml): hooks here span the whole run.
import { afterAll } from 'bun:test';
import { shutdownServers } from './server.ts';

afterAll(shutdownServers);
