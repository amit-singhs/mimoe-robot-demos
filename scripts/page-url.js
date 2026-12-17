#!/usr/bin/env node
// Prints the address to open a mim's page from another device (e.g. a phone)
// on the same network:  node scripts/page-url.js joint-health [port]
const os = require('os');

const name = process.argv[2] || 'joint-health';
const port = process.argv[3] || process.env.MIMOE_PORT || '8083';
const addrs = [];
for (const [iface, list] of Object.entries(os.networkInterfaces())) {
  for (const a of list || []) {
    if (a.family === 'IPv4' && !a.internal && !/^169\.254\./.test(a.address)) addrs.push({ iface, ip: a.address });
  }
}
const path = `/api/${name}/v1/`;
console.log(`\nOpen this on your phone (same Wi-Fi as this computer):\n`);
if (!addrs.length) console.log(`  (no network address found: is this computer on Wi-Fi?)`);
addrs.forEach(({ iface, ip }) => console.log(`  http://${ip}:${port}${path}#key=<JOINT_HEALTH_API_KEY>    (${iface})`));
console.log(`\nFirst check it loads at all:  http://${addrs[0] ? addrs[0].ip : '<this-ip>'}:${port}${path}healthcheck\n`);
