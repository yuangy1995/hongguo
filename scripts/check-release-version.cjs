const assert = require('node:assert/strict');
const { availableRelease } = require('../src/native/app-update');

const ordered = ['1.7', '1.8', '1.9', '1.71', '1.74', '1.75', '1.75.1', '1.76', '1.99', '1.100', '2.0', '2.9', '3.0', '3.1', '3.2', '3.3', '3.4', '3.5', '3.6', '3.7', '3.8', '3.9', '4.0', '4.1', '4.2', '4.3', '4.4', '4.5', '4.6', '4.7', '4.8', '4.9', '5.0', '5.1', '5.2', '5.3', '5.4', '5.5', '5.6', '5.7', '5.8', '5.9', '6.0', '6.1', '6.2', '6.3', '6.4', '6.5', '6.6', '6.7', '6.8', '6.9', '7.0', '7.1', '7.2', '7.3', '7.4', '7.5', '7.6', '7.7', '7.8', '7.9', '8.0', '8.1'];
let checks = 0;
for (let current = 0; current < ordered.length; current++) {
  for (let next = 0; next < ordered.length; next++) {
    const release = availableRelease({ tag_name: `v${ordered[next]}` }, ordered[current]);
    assert.equal(release?.version || null, next > current ? ordered[next].split('.').length === 2 ? ordered[next] + '.0' : ordered[next] : null,
      `${ordered[current]} to ${ordered[next]}`);
    checks++;
  }
}
for (const tag of ['v1.75', '1.75', 'v1.75.0', '1.75.0']) {
  assert.equal(availableRelease({ tag_name: tag }, '1.75.0'), null);
}
for (const tag of ['v1.76-beta.1', 'v1.76.0-beta.1', 'garbage', '1.76.0.1', '1.9007199254740992']) {
  assert.equal(availableRelease({ tag_name: tag }, '1.75.0'), null);
}
for (const flags of [{ prerelease: true }, { draft: true }]) {
  assert.equal(availableRelease({ tag_name: 'v2.0', ...flags }, '1.75.0'), null);
}
const pkg = require('../package.json');
const lock = require('../package-lock.json');
const macBuild = require('../build/electron-builder-mac.cjs');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { appUpdateSource } = require('../src/native/app-update');
const macSource = appUpdateSource('darwin');
assert.equal(pkg.macRelease.version, pkg.version);
assert.equal(macBuild.buildVersion, pkg.macRelease.version);
assert.equal(macBuild.extraMetadata.version, pkg.macRelease.version);
assert.equal(macBuild.mac.artifactName, 'hongguo-downloader-${version}-mac-${arch}.${ext}');
assert.deepEqual(macBuild.publish, { provider: 'github', owner: 'yuangy1995', repo: 'hongguo' });
assert.deepEqual(macBuild.publish, macSource.feed);
assert.deepEqual(pkg.build.publish, macSource.feed);
for (const platform of ['win32', 'linux']) {
  assert.deepEqual(appUpdateSource(platform).feed, macSource.feed);
}
assert.equal(availableRelease({ tag_name: 'v1.0.0' }, '7.7.0'), null);
const { provider, owner, repo } = yaml.load(fs.readFileSync(path.join(__dirname, '../build/app-update.yml'), 'utf8'));
assert.deepEqual({ provider, owner, repo }, macSource.feed);
assert.deepEqual(availableRelease({ tag_name: 'v1.0.0' }, '0.9.0'), {
  version: '1.0.0', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.0',
});
assert.equal(availableRelease({ tag_name: 'v1.0.0' }, '1.0.0', macSource), null);
assert.deepEqual(availableRelease({ tag_name: 'v1.0.1' }, '1.0.0', macSource), {
  version: '1.0.1', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.1',
});
assert.equal(availableRelease({ tag_name: 'v1.1.0' }, '1.0.0', macSource).version, '1.1.0');
for (const current of ['1.0.0', '1.0.1']) {
  assert.deepEqual(availableRelease({ tag_name: 'v1.0.2' }, current, macSource), {
    version: '1.0.2', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.2',
  });
}
assert.deepEqual(availableRelease({ tag_name: 'v1.0.3' }, '1.0.2', macSource), {
  version: '1.0.3', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.3',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.4' }, '1.0.3', macSource), {
  version: '1.0.4', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.4',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.5' }, '1.0.4', macSource), {
  version: '1.0.5', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.5',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.6' }, '1.0.5', macSource), {
  version: '1.0.6', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.6',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.7' }, '1.0.6', macSource), {
  version: '1.0.7', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.7',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.8' }, '1.0.7', macSource), {
  version: '1.0.8', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.8',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.9' }, '1.0.8', macSource), {
  version: '1.0.9', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.9',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.10' }, '1.0.9', macSource), {
  version: '1.0.10', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.10',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.11' }, '1.0.10', macSource), {
  version: '1.0.11', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.11',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.12' }, '1.0.11', macSource), {
  version: '1.0.12', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.12',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.13' }, '1.0.12', macSource), {
  version: '1.0.13', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.13',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.14' }, '1.0.13', macSource), {
  version: '1.0.14', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.14',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.15' }, '1.0.14', macSource), {
  version: '1.0.15', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.15',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.16' }, '1.0.15', macSource), {
  version: '1.0.16', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.16',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.17' }, '1.0.16', macSource), {
  version: '1.0.17', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.17',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.0.18' }, '1.0.17', macSource), {
  version: '1.0.18', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.0.18',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.0' }, '1.0.18', macSource), {
  version: '1.1.0', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.0',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.1' }, '1.1.0', macSource), {
  version: '1.1.1', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.1',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.2' }, '1.1.1', macSource), {
  version: '1.1.2', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.2',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.3' }, '1.1.2', macSource), {
  version: '1.1.3', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.3',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.4' }, '1.1.3', macSource), {
  version: '1.1.4', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.4',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.5' }, '1.1.4', macSource), {
  version: '1.1.5', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.5',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.6' }, '1.1.5', macSource), {
  version: '1.1.6', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.6',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.7' }, '1.1.6', macSource), {
  version: '1.1.7', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.7',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.8' }, '1.1.7', macSource), {
  version: '1.1.8', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.8',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.9' }, '1.1.8', macSource), {
  version: '1.1.9', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.9',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.10' }, '1.1.9', macSource), {
  version: '1.1.10', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.10',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.11' }, '1.1.10', macSource), {
  version: '1.1.11', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.11',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.12' }, '1.1.11', macSource), {
  version: '1.1.12', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.12',
});
assert.deepEqual(availableRelease({ tag_name: 'v1.1.13' }, '1.1.12', macSource), {
  version: '1.1.13', url: 'https://github.com/yuangy1995/hongguo/releases/tag/v1.1.13',
});
assert.equal(pkg.version, '1.1.13', 'Current source release target must be 1.1.13');
const effectiveBuildVersion = pkg.build.buildVersion ?? pkg.version;
assert.equal(
  effectiveBuildVersion,
  pkg.version,
  `Desktop buildVersion (${effectiveBuildVersion}) must match package version (${pkg.version}) so CFBundleVersion does not collide with the next release`,
);
assert.equal(lock.version, pkg.version, 'Lockfile version must match the release');
assert.equal(lock.packages[''].version, pkg.version, 'Lockfile root package must match the release');
assert.equal(availableRelease({ tag_name: 'v2.0' }, '1.80.0').version, '2.0.0');
assert.equal(availableRelease({ tag_name: 'v2.0' }, '2.0.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.1' }, '3.0.0').version, '3.1.0');
assert.equal(availableRelease({ tag_name: 'v3.1' }, '3.1.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.2' }, '3.1.0').version, '3.2.0');
assert.equal(availableRelease({ tag_name: 'v3.2' }, '3.2.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.3' }, '3.2.0').version, '3.3.0');
assert.equal(availableRelease({ tag_name: 'v3.3' }, '3.3.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.4' }, '3.3.0').version, '3.4.0');
assert.equal(availableRelease({ tag_name: 'v3.4' }, '3.4.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.5' }, '3.4.0').version, '3.5.0');
assert.equal(availableRelease({ tag_name: 'v3.5' }, '3.5.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.6' }, '3.5.0').version, '3.6.0');
assert.equal(availableRelease({ tag_name: 'v3.6' }, '3.6.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.7' }, '3.6.0').version, '3.7.0');
assert.equal(availableRelease({ tag_name: 'v3.7' }, '3.7.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.8' }, '3.7.0').version, '3.8.0');
assert.equal(availableRelease({ tag_name: 'v3.8' }, '3.8.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.9' }, '3.8.0').version, '3.9.0');
assert.equal(availableRelease({ tag_name: 'v3.9' }, '3.9.0'), null);
assert.equal(availableRelease({ tag_name: 'v4.0' }, '3.9.0').version, '4.0.0');
assert.equal(availableRelease({ tag_name: 'v4.1' }, '4.0.0').version, '4.1.0');
assert.equal(availableRelease({ tag_name: 'v4.2' }, '4.1.0').version, '4.2.0');
assert.equal(availableRelease({ tag_name: 'v4.3' }, '4.2.0').version, '4.3.0');
assert.equal(availableRelease({ tag_name: 'v4.4' }, '4.3.0').version, '4.4.0');
assert.equal(availableRelease({ tag_name: 'v4.5' }, '4.4.0').version, '4.5.0');
assert.equal(availableRelease({ tag_name: 'v4.6' }, '4.5.0').version, '4.6.0');
assert.equal(availableRelease({ tag_name: 'v4.7' }, '4.6.0').version, '4.7.0');
assert.equal(availableRelease({ tag_name: 'v4.8' }, '4.7.0').version, '4.8.0');
assert.equal(availableRelease({ tag_name: 'v4.9' }, '4.8.0').version, '4.9.0');
assert.equal(availableRelease({ tag_name: 'v5.0' }, '4.9.0').version, '5.0.0');
assert.equal(availableRelease({ tag_name: 'v5.1' }, '5.0.0').version, '5.1.0');
assert.equal(availableRelease({ tag_name: 'v5.2' }, '5.1.0').version, '5.2.0');
assert.equal(availableRelease({ tag_name: 'v5.3' }, '5.2.0').version, '5.3.0');
for (const current of ['5.3', '5.3.0']) {
  for (const tag of ['v5.3', '5.3', 'v5.3.0', '5.3.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const current of ['5.2', '5.2.0']) {
  for (const tag of ['v5.2', '5.2', 'v5.2.0', '5.2.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const current of ['5.1', '5.1.0']) {
  for (const tag of ['v5.1', '5.1', 'v5.1.0', '5.1.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const current of ['5.0', '5.0.0']) {
  for (const tag of ['v5.0', '5.0', 'v5.0.0', '5.0.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const artifact of [pkg.build.artifactName, pkg.build.portable.artifactName, pkg.build.nsis.artifactName, pkg.build.linux.artifactName]) {
  assert(artifact.includes('-${version}-'), 'Download filenames include the full release version');
}

assert.equal(availableRelease({ tag_name: 'v5.4' }, '5.3.0').version, '5.4.0');
assert.equal(availableRelease({ tag_name: 'v5.4' }, '5.4.0'), null);
assert.equal(availableRelease({ tag_name: 'v5.5' }, '5.4.0').version, '5.5.0');
assert.equal(availableRelease({ tag_name: 'v5.5' }, '5.5.0'), null);

assert.equal(availableRelease({ tag_name: 'v5.6' }, '5.5.0').version, '5.6.0');
assert.equal(availableRelease({ tag_name: 'v5.6' }, '5.6.0'), null);

assert.equal(availableRelease({ tag_name: 'v5.7' }, '5.6.0').version, '5.7.0');
assert.equal(availableRelease({ tag_name: 'v5.7' }, '5.7.0'), null);

assert.equal(availableRelease({ tag_name: 'v5.8' }, '5.7.0').version, '5.8.0');
assert.equal(availableRelease({ tag_name: 'v5.8' }, '5.8.0'), null);

assert.equal(availableRelease({ tag_name: 'v5.9' }, '5.8.0').version, '5.9.0');
for (const current of ['5.9', '5.9.0']) {
  for (const tag of ['v5.9', '5.9', 'v5.9.0', '5.9.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
assert.equal(availableRelease({ tag_name: 'v6.0' }, '5.9.0').version, '6.0.0');
assert.equal(availableRelease({ tag_name: 'v6.3' }, '6.2.0').version, '6.3.0');
assert.equal(availableRelease({ tag_name: 'v6.3' }, '6.3.0'), null);

for (const current of ['6.0', '6.0.0']) for (const tag of ['v6.0', '6.0', 'v6.0.0', '6.0.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v6.1' }, '6.0.0').version, '6.1.0');
for (const current of ['6.1', '6.1.0']) for (const tag of ['v6.1', '6.1', 'v6.1.0', '6.1.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v6.2' }, '6.1.0').version, '6.2.0');
for (const current of ['6.2', '6.2.0']) for (const tag of ['v6.2', '6.2', 'v6.2.0', '6.2.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v6.4' }, '6.3.0').version, '6.4.0');
assert.equal(availableRelease({ tag_name: 'v6.4' }, '6.4.0'), null);

assert.equal(availableRelease({ tag_name: 'v6.5' }, '6.4.0').version, '6.5.0');
assert.equal(availableRelease({ tag_name: 'v6.5' }, '6.5.0'), null);

assert.equal(availableRelease({ tag_name: 'v6.6' }, '6.5.0').version, '6.6.0');
assert.equal(availableRelease({ tag_name: 'v6.6' }, '6.6.0'), null);

assert.equal(availableRelease({ tag_name: 'v6.7' }, '6.6.0').version, '6.7.0');
assert.equal(availableRelease({ tag_name: 'v6.7' }, '6.7.0'), null);

assert.equal(availableRelease({ tag_name: 'v6.8' }, '6.7.0').version, '6.8.0');
for (const current of ['6.8', '6.8.0']) {
  for (const tag of ['v6.8', '6.8', 'v6.8.0', '6.8.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null);
  }
}

assert.equal(availableRelease({ tag_name: 'v6.9' }, '6.8.0').version, '6.9.0');
for (const current of ['6.9', '6.9.0']) for (const tag of ['v6.9', '6.9', 'v6.9.0', '6.9.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v7.0' }, '6.9.0').version, '7.0.0');
for (const current of ['7.0', '7.0.0']) for (const tag of ['v7.0', '7.0', 'v7.0.0', '7.0.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v7.5' }, '7.4.0').version, '7.5.0');
for (const current of ['7.5', '7.5.0']) for (const tag of ['v7.5', '7.5', 'v7.5.0', '7.5.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v7.6' }, '7.5.0').version, '7.6.0');
for (const current of ['7.6', '7.6.0']) for (const tag of ['v7.6', '7.6', 'v7.6.0', '7.6.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v7.7' }, '7.6.0').version, '7.7.0');
for (const current of ['7.7', '7.7.0']) for (const tag of ['v7.7', '7.7', 'v7.7.0', '7.7.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v7.8' }, '7.7.0').version, '7.8.0');
for (const current of ['7.8', '7.8.0']) for (const tag of ['v7.8', '7.8', 'v7.8.0', '7.8.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v7.9' }, '7.8.0').version, '7.9.0');
for (const current of ['7.9', '7.9.0']) for (const tag of ['v7.9', '7.9', 'v7.9.0', '7.9.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.0' }, '7.9.0').version, '8.0.0');
for (const current of ['8.0', '8.0.0']) for (const tag of ['v8.0', '8.0', 'v8.0.0', '8.0.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.1' }, '8.0.0').version, '8.1.0');
for (const current of ['8.1', '8.1.0']) for (const tag of ['v8.1', '8.1', 'v8.1.0', '8.1.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

console.log(`PASS ${checks} version pairs, equivalent versions, invalid versions and unpublished releases`);
