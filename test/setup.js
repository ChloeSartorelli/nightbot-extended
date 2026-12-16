// Runs before every test file. Gives each test an empty database with the migrations applied,
// and blocks every outbound request that a test did not mock.
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { network, unhandledRequests } from './network.js';

beforeAll(() => {
    network.enable();
});

beforeEach(async () => {
    unhandledRequests.length = 0;
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

afterEach(async () => {
    network.resetHandlers();
    await reset();
    // Fails the test even if the code under test caught the error.
    expect(unhandledRequests).toEqual([]);
});

afterAll(() => {
    network.disable();
});
