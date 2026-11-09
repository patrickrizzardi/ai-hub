// What does Blender's official host answer a plain Bun fetch (what the hub's vendor.ts uses)?
// Run in the hub image: bun blender-probe.ts
const urls = [
  'https://download.blender.org/release/Blender5.2/blender-5.2.3.sha256',
  'https://download.blender.org/release/Blender5.2/blender-5.2.3-linux-x64.tar.xz',
  'https://download.blender.org/release/',
  'https://www.blender.org/download/release/Blender5.2/blender-5.2.3-linux-x64.tar.xz/',
  'https://ftp.nluug.nl/pub/graphics/blender/release/Blender5.2/blender-5.2.3.sha256',
  'https://mirrors.dotsrc.org/blender/blender-release/Blender5.2/blender-5.2.3.sha256',
  'https://mirror.clarkson.edu/blender/release/Blender5.2/blender-5.2.3.sha256',
];
const agents: Array<Record<string, string>> = [
  {},
  { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0' },
];
for (const url of urls) {
  for (const headers of agents) {
    const label = headers['user-agent'] ? 'browser UA' : 'Bun default UA';
    try {
      const res = await fetch(url, { method: 'HEAD', headers, redirect: 'manual' });
      console.log(
        `${res.status} ${label} ${url} ${res.headers.get('cf-mitigated') ?? ''} ${res.headers.get('location') ?? ''}`,
      );
    } catch (error) {
      console.log(`ERR ${label} ${url} ${(error as Error).message}`);
    }
  }
}
