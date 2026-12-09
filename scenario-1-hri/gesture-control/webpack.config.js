// Bundles the mim into a single ES5 file for mimOE's Duktape JS runtime.
// Same toolchain as mimik's reference mims. DEBUG=true keeps it readable.
const path = require('path');
const TerserPlugin = require('terser-webpack-plugin');

const DEBUG = process.env.DEBUG === 'true';

module.exports = {
  mode: DEBUG ? 'development' : 'production',
  target: ['web', 'es5'],
  entry: ['./src/polyfills.js', './src/index.js'],
  output: { path: path.resolve(__dirname, 'build'), filename: 'index.js' },
  optimization: {
    minimize: true,
    minimizer: [new TerserPlugin({
      extractComments: false,
      terserOptions: DEBUG
        ? { format: { beautify: true, comments: false }, mangle: false, keep_fnames: true }
        : { format: { comments: false } },
    })],
  },
  module: {
    rules: [
      // The browser capture page is bundled into the mim as a plain string.
      { test: /\.html$/, type: 'asset/source' },
      {
        test: /\.(?:js|mjs|cjs)$/,
        exclude: [/node_modules[\\/]webpack[\\/]buildin/, /node_modules[\\/]@babel[\\/]runtime/, /node_modules[\\/]core-js/],
        use: {
          loader: 'babel-loader',
          options: {
            presets: [['@babel/preset-env', { useBuiltIns: false, modules: 'commonjs', targets: { browsers: ['ie 11'] } }]],
            sourceType: 'unambiguous',
          },
        },
      },
    ],
  },
  resolve: {
    symlinks: false,
    modules: [path.resolve(__dirname, 'node_modules'), 'node_modules'],
    fallback: { url: require.resolve('url/') },
  },
  devtool: DEBUG ? 'source-map' : false,
};
