import type { Config } from 'jest';

const config: Config = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  testRegex: '.*\\.spec\\.ts$',
  transform: { '^.+\\.(t|j)s$': 'ts-jest' },
  collectCoverageFrom: ['packages/**/*.ts', 'apps/**/*.ts', '!**/*.spec.ts', '!**/main.ts'],
  coverageDirectory: './coverage',
  testEnvironment: 'node',
  moduleNameMapper: {
    '^@nairacloud/common(.*)$': '<rootDir>/packages/common/src$1',
    '^@nairacloud/mongoose(.*)$': '<rootDir>/packages/mongoose/src$1',
    '^@nairacloud/provider-adapter(.*)$': '<rootDir>/packages/provider-adapter/src$1',
    '^@nairacloud/instance-platform(.*)$': '<rootDir>/packages/instance-platform/src$1',
    '^@nairacloud/domain(.*)$': '<rootDir>/packages/domain/src$1',
  },
};

export default config;
