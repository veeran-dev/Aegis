const TRADING_DIRS = [
  'bus',
  'clock',
  'config',
  'types',
  'logger',
  'levels',
  'indicators',
  'news',
  'signal-engine',
  'risk-manager',
  'execution',
  'orchestrator',
  'shared',
  'scanner',
  'simulator',
  'swing',
  'picks',
  'pick-trades',
];

// Pipeline files inside the pre-existing market-data directory.
const MARKET_DATA_PIPELINE_FILES = [
  'aggregate15m',
  'backfill',
  'candleBuilder',
  'candleRepository',
  'feedHealth',
  'historyLoader',
  'kiteTickerAdapter',
  'marketPipeline',
  'rateLimiter',
  'replay',
  'sessionBuckets',
  'storedTick',
  'tickCleaner',
].map((name) => `src/market-data/${name}.ts`);

const noDateNow = {
  selector:
    "CallExpression[callee.object.name='Date'][callee.property.name='now']",
  message: 'Use the injected Clock instead of Date.now().',
};
const noNewDate = {
  selector: "NewExpression[callee.name='Date'][arguments.length=0]",
  message: 'Use the injected Clock instead of new Date().',
};
const noBrokerOrders = {
  selector:
    'CallExpression[callee.property.name=/^(placeOrder|modifyOrder|cancelOrder)$/]',
  message: 'Broker order APIs may only be called from src/execution/.',
};

module.exports = {
  parser: '@typescript-eslint/parser',
  parserOptions: {
    project: 'tsconfig.json',
    tsconfigRootDir: __dirname,
    sourceType: 'module',
  },
  plugins: ['@typescript-eslint/eslint-plugin'],
  extends: [
    'plugin:@typescript-eslint/recommended',
    'plugin:prettier/recommended',
  ],
  root: true,
  env: {
    node: true,
    jest: true,
  },
  ignorePatterns: ['.eslintrc.js'],
  rules: {
    '@typescript-eslint/interface-name-prefix': 'off',
    '@typescript-eslint/explicit-function-return-type': 'off',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    '@typescript-eslint/no-explicit-any': 'off',
    'no-restricted-syntax': ['error', noBrokerOrders],
  },
  overrides: [
    {
      // Trading pipeline: strict typing, injected time, no stray logging.
      files: [
        ...TRADING_DIRS.map((dir) => `src/${dir}/**/*.ts`),
        ...MARKET_DATA_PIPELINE_FILES,
      ],
      rules: {
        '@typescript-eslint/no-explicit-any': 'error',
        'no-console': 'error',
        'no-restricted-syntax': ['error', noDateNow, noNewDate, noBrokerOrders],
      },
    },
    {
      // The one place that reads the real clock.
      files: ['src/clock/realClock.ts'],
      rules: { 'no-restricted-syntax': ['error', noBrokerOrders] },
    },
    {
      // Only Execution talks to the broker's order APIs.
      files: ['src/execution/**/*.ts'],
      rules: { 'no-restricted-syntax': ['error', noDateNow, noNewDate] },
    },
    {
      // Risk manager and Execution must stay free of any AI/LLM client.
      files: ['src/risk-manager/**/*.ts', 'src/execution/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                group: [
                  'openai',
                  'openai/*',
                  '@anthropic-ai/*',
                  '@google/*',
                  '@langchain/*',
                  'ai',
                  // The News module itself (shared types under src/types are fine).
                  '../news',
                  '../news/*',
                  '../../news',
                  '../../news/*',
                ],
                message:
                  'LLM clients are forbidden in risk-manager and execution.',
              },
            ],
          },
        ],
      },
    },
    {
      files: ['**/*.spec.ts', 'test/**/*.ts'],
      rules: { 'no-restricted-syntax': 'off' },
    },
  ],
};
