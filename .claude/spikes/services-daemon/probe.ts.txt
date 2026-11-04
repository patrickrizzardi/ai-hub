// Run with bun inside the hub stand-in: opens a TCP connection to each published service port on
// services-host and reports whether it connected.
const targets: [string, number][] = [
  ['services-host', 15432],
  ['services-host', 13306],
  ['services-host', 13307],
  ['services-host', 16379],
]
for (const [host, port] of targets) {
  const result = await new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), 3000)
    Bun.connect({
      hostname: host,
      port,
      socket: {
        open(s) {
          clearTimeout(timer)
          s.end()
          resolve('connected')
        },
        data() {},
        error(_s, e) {
          clearTimeout(timer)
          resolve(`error ${e.message}`)
        },
        connectError(_s, e) {
          clearTimeout(timer)
          resolve(`connectError ${e.message}`)
        },
      },
    }).catch((e) => {
      clearTimeout(timer)
      resolve(`throw ${e.message}`)
    })
  })
  console.log(`${host}:${port} ${result}`)
}
