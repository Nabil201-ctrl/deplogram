// The API test suite uses MongoDatabase's in-memory adapter. Set these in
// the worker setup phase, before Nest modules are imported by test files.
process.env.NODE_ENV = 'test';
process.env.VITEST = 'true';
