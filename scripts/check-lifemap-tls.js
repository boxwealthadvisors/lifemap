// A fresh, certificate-verified TLS handshake with only the hybrid group offered.
// Checks two fixed LifeMap endpoints. No HTTP requests, tokens or customer data.
import { connect } from 'node:tls'

const group = 'X25519MLKEM768'
async function verify(host) {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host, servername: host, port: 443, rejectUnauthorized: true,
      minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: group,
    })
    socket.setTimeout(12000, () => socket.destroy(new Error('Timeout')))
    socket.once('error', reject)
    socket.once('secureConnect', () => {
      const verified = socket.authorized && !socket.isSessionReused() && socket.getProtocol() === 'TLSv1.3'
      const cipher = socket.getCipher().name
      socket.destroy()
      if (!verified) return reject(new Error('Unverified handshake'))
      resolve({ host, protocol: 'TLSv1.3', onlyGroupOffered: group, cipher })
    })
    socket.once('close', () => reject(new Error('Closed before handshake')))
  })
}
const hosts = ['lifemap.finance', 'lifemaps-backend-yzb6.onrender.com']
const results = await Promise.allSettled(hosts.map(verify))
for (const [i, result] of results.entries()) {
  if (result.status === 'fulfilled') console.log(JSON.stringify(result.value))
  else {
    console.error(hosts[i], 'hybrid TLS not confirmed. Check network, certificate and Node/OpenSSL support.')
    process.exitCode = 1
  }
}
