import { pathToFileURL } from 'node:url';

export async function checkRelease(ref, version, fetchRegistry = fetch) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version || '')) {
    throw new Error('Choose an explicit stable x.y.z version');
  }
  if (ref !== 'refs/heads/main' && ref !== `refs/tags/v${version}`) {
    throw new Error('Publish from main or the tag matching the selected version');
  }

  const response = await fetchRegistry('https://registry.npmjs.org/stdout2webstream');
  if (!response.ok) throw new Error(`npm version lookup failed with HTTP ${response.status}`);
  const { versions } = await response.json();
  if (!versions || typeof versions !== 'object' || Array.isArray(versions)) {
    throw new Error('Invalid npm version metadata');
  }
  const platforms = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'];
  for (const candidate of [version, ...platforms.map(platform => `${version}-${platform}`)]) {
    if (Object.hasOwn(versions, candidate)) throw new Error(`${candidate} already exists on npm`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkRelease(process.env.GITHUB_REF, process.env.RELEASE_VERSION);
}
