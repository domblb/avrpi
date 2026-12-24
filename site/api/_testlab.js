'use strict';
// Google's test robots (Firebase Test Lab) install and drive the app after each upload to Google Play. They would count as
// users and send empty reports. The app already asks Android (setting "firebase.test.lab"), which was not enough on
// 23 December 2026: the website also recognises them by the address blocks Google publishes for these devices.
// Never by country or region: real users live there too.
// Privacy: the address is compared here and forgotten. It is neither stored, logged nor returned.
// Source: https://firebase.google.com/docs/test-lab/android/get-started#ip-blocks (read on 23 December 2026, updated about
// once a year; also `gcloud beta firebase test ip-blocks list`). Blocks Google lists as no longer used are left out.
const net = require('node:net');

const BLOCKS = [
  // Physical devices and Arm virtual devices
  '70.32.128.0/19', '108.177.6.0/23', '108.177.18.192/26', '108.177.24.160/27', '108.177.25.128/27', '108.177.26.128/26',
  '108.177.29.0/27', '108.177.29.64/27', '108.177.29.192/26', '108.177.31.160/27', '172.217.120.64/26', '172.217.120.128/26',
  '199.36.156.8/29', '199.36.156.16/28', '209.85.131.0/27',
  '2001:4860:1008::/48', '2001:4860:1018::/48', '2001:4860:1019::/48', '2001:4860:101d::/48', '2001:4860:101e::/48',
  '2001:4860:1020::/48', '2001:4860:1022::/48', '2001:4860:1031::/48', '2001:4860:1037::/48', '2001:4860:1038::/48', '2001:4860:103a::/48',
  // Other virtual devices
  '34.68.194.64/29', '34.69.234.64/29', '34.73.34.72/29', '34.73.178.72/29', '34.74.10.72/29', '34.136.2.136/29',
  '34.136.50.136/29', '34.145.234.144/29', '35.192.160.56/29', '35.196.166.80/29', '35.196.169.240/29', '35.203.128.0/28',
  '35.234.176.160/28', '35.243.2.0/27', '35.245.243.240/29', '199.192.115.0/30', '199.192.115.8/30', '199.192.115.16/29',
];
const list = new net.BlockList();
for (const b of BLOCKS) { const [ip, bits] = b.split('/'); list.addSubnet(ip, Number(bits), net.isIPv6(ip) ? 'ipv6' : 'ipv4'); }

// Vercel sets both headers itself and overwrites what the client sent. An unreadable address counts as a person.
function fromTestLab(headers) {
  const ip = String(headers?.['x-real-ip'] || headers?.['x-forwarded-for'] || '').split(',')[0].trim().replace(/^::ffff:(?=\d+\.)/i, '');
  const v = net.isIP(ip);
  return v !== 0 && list.check(ip, v === 6 ? 'ipv6' : 'ipv4');
}
module.exports = { fromTestLab, BLOCKS };
