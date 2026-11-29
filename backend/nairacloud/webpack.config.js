const path = require('path');
const nodeExternals = require('webpack-node-externals');

module.exports = (options, webpack) => {
  const lazyImports = [
    '@nestjs/microservices/microservices-module',
    '@nestjs/websockets/socket-module',
    '@nestjs/microservices',
    'class-transformer/storage',
  ];

  return {
    ...options,
    externals: [
      nodeExternals({
        allowlist: [/^@nairacloud\//],
      }),
    ],
    resolve: {
      ...options.resolve,
      alias: {
        ...(options.resolve && options.resolve.alias),
        '@nairacloud/common': path.resolve(__dirname, 'packages/common/src'),
        '@nairacloud/mongoose': path.resolve(__dirname, 'packages/mongoose/src'),
        '@nairacloud/provider-adapter': path.resolve(
          __dirname,
          'packages/provider-adapter/src',
        ),
        '@nairacloud/domain': path.resolve(__dirname, 'packages/domain/src'),
      },
      extensions: ['.ts', '.js', '.json'],
    },
    plugins: [
      ...options.plugins,
      new webpack.IgnorePlugin({
        checkResource(resource) {
          if (lazyImports.includes(resource)) {
            try {
              require.resolve(resource);
            } catch {
              return true;
            }
          }
          return false;
        },
      }),
    ],
  };
};
