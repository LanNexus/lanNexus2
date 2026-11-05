// Test setup - loaded by bunfig.toml [test] preload
// Sets test environment variables if not already set
process.env.NODE_ENV ??= 'test';
process.env.DATABASE_PATH ??= './data/test.db';
process.env.LOG_LEVEL ??= 'error';
