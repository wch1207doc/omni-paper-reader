/**
 * scripts/pack-win.mjs — 在 macOS / Windows 上零 Wine 交叉打包 Windows x64 便携版 (.exe + .zip)
 *
 * 教学说明：
 * 1. 从国内高速镜像 (npmmirror) 下载并缓存官方 `electron-vX.Y.Z-win32-x64.zip`（约 105MB，仅首次下载）；
 * 2. 解压到 `release/win-x64/全能文献阅读工具/`，注入最新的前端 `dist/`、主进程 `dist-electron/` 与 `build/icon.ico`；
 * 3. 使用纯 JS 的 `resedit` 直接把 Pearl Bookmarks 多分辨率图标与中文版本信息写入 `全能文献阅读工具.exe`（无需 Wine！）；
 * 4. 顺带打包成 `release/win-x64/全能文献阅读工具-win-x64.zip`，拷贝到任意 Windows 10/11 电脑解压双击即可运行！
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ResEdit from 'resedit';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));
const electronPkg = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'node_modules', 'electron', 'package.json'), 'utf-8')
);
const electronVersion = electronPkg.version;
const appDisplayName = '全能文献阅读工具';

const cacheDir = path.join(os.homedir(), '.cache', 'omni-paper-electron');
const winZipName = `electron-v${electronVersion}-win32-x64.zip`;
const cachedZip = path.join(cacheDir, winZipName);

const outBase = path.join(rootDir, 'release', 'win-x64');
const appDir = path.join(outBase, appDisplayName);
const outZip = path.join(outBase, `${appDisplayName}-win-x64.zip`);
const resourcesDir = path.join(appDir, 'resources');
const appPayloadDir = path.join(resourcesDir, 'app');
const iconSrc = path.join(rootDir, 'build', 'icon.ico');

// 1. 下载（或复用缓存）Windows x64 Electron 运行时
fs.mkdirSync(cacheDir, { recursive: true });
if (!fs.existsSync(cachedZip) || fs.statSync(cachedZip).size < 50 * 1024 * 1024) {
  const mirrorUrl = `https://npmmirror.com/mirrors/electron/${electronVersion}/${winZipName}`;
  console.log(`1/5 正在从国内镜像下载 Windows Electron v${electronVersion} 运行时...`);
  console.log(`    ${mirrorUrl}`);
  execFileSync('curl', ['-fL', '--retry', '3', '-o', cachedZip, mirrorUrl], { stdio: 'inherit' });
} else {
  console.log(`1/5 复用本地缓存的 Windows Electron v${electronVersion} 运行时...`);
}

// 2. 解压 Windows Electron 壳子
console.log('2/5 解压 Windows x64 运行时框架...');
fs.rmSync(appDir, { recursive: true, force: true });
fs.rmSync(outZip, { force: true });
fs.mkdirSync(appDir, { recursive: true });
execFileSync('unzip', ['-q', cachedZip, '-d', appDir], { stdio: 'inherit' });

// 3. 注入前端 dist、Electron 主进程、图标与 package.json
console.log('3/5 注入前端 dist、Electron 主进程与 Windows 图标...');
const defaultAsar = path.join(resourcesDir, 'default_app.asar');
if (fs.existsSync(defaultAsar)) fs.rmSync(defaultAsar, { force: true });

fs.mkdirSync(appPayloadDir, { recursive: true });
fs.cpSync(path.join(rootDir, 'dist'), path.join(appPayloadDir, 'dist'), { recursive: true });
fs.cpSync(path.join(rootDir, 'dist-electron'), path.join(appPayloadDir, 'dist-electron'), {
  recursive: true,
});
if (fs.existsSync(iconSrc)) {
  fs.mkdirSync(path.join(appPayloadDir, 'build'), { recursive: true });
  fs.copyFileSync(iconSrc, path.join(appPayloadDir, 'build', 'icon.ico'));
}
fs.writeFileSync(
  path.join(appPayloadDir, 'package.json'),
  JSON.stringify(
    {
      name: rootPkg.name,
      version: rootPkg.version,
      main: rootPkg.main,
    },
    null,
    2
  )
);

// 4. 重命名 electron.exe -> 全能文献阅读工具.exe，并用 resedit 写入自定义图标和中文元信息
console.log('4/5 写入 Windows .exe 图标与中文应用元信息...');
const rawExe = path.join(appDir, 'electron.exe');
const targetExe = path.join(appDir, `${appDisplayName}.exe`);

try {
  const exeBuf = fs.readFileSync(rawExe);
  const exe = ResEdit.NtExecutable.from(exeBuf, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  if (fs.existsSync(iconSrc)) {
    const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(iconSrc));
    const existingIcons = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
    const iconGroupId = existingIcons.length > 0 ? existingIcons[0].id : 1;
    const iconLang = existingIcons.length > 0 ? existingIcons[0].lang : 1033;
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      res.entries,
      iconGroupId,
      iconLang,
      iconFile.icons.map((item) => item.data)
    );
  }

  const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (viList.length > 0) {
    const vi = viList[0];
    const [maj = 1, min = 0, pat = 0] = rootPkg.version.split('.').map((n) => parseInt(n, 10) || 0);
    vi.setFileVersion(maj, min, pat, 0, 1033);
    vi.setProductVersion(maj, min, pat, 0, 1033);
    vi.setStringValues(
      { lang: 1033, codepage: 1200 },
      {
        FileDescription: appDisplayName,
        ProductName: appDisplayName,
        OriginalFilename: `${appDisplayName}.exe`,
        InternalName: 'omni-paper-reader',
        CompanyName: 'OmniPaperReader',
      }
    );
    vi.outputToResourceEntries(res.entries);
  }

  res.outputResource(exe);
  fs.writeFileSync(targetExe, Buffer.from(exe.generate()));
  fs.rmSync(rawExe, { force: true });
} catch (err) {
  console.warn('⚠️ resedit 写入图标失败，回退为直接重命名 exe：', err.message);
  fs.renameSync(rawExe, targetExe);
}

// 写入一份简洁的 Windows 使用说明（带 UTF-8 BOM，确保所有版本 Windows 记事本打开中文绝不乱码）
fs.writeFileSync(
  path.join(appDir, 'Windows使用说明.txt'),
  '\uFEFF' +
    [
      '全能文献阅读工具（Windows 64位便携版）',
      '========================================',
      '1. 请先将整个压缩包完整解压到本地文件夹，然后双击「全能文献阅读工具.exe」启动。',
      '2. 无需安装 Python 或其他依赖，也无需手动填写服务器地址，直接登录账号即可与 Mac、vivo Pad、iPhone 实时同步！',
      '3. 在文献管理库中点击任意文献，首次会自动缓存到本机并调用 WPS / Adobe / 系统默认阅读器打开，以后再次打开零流量秒开。',
      '4. 在软件任意页面点击鼠标右键，可快速「刷新最新云端数据」或「打开本机文献缓存文件夹」。',
    ].join('\r\n'),
  'utf-8'
);

// 5. 使用 Python zipfile 生成严格带 UTF-8 文件名标记位 (bit 11 / 0x0800) 的标准 ZIP：
// 彻底解决 macOS `ditto` 打包的中文文件名在 Windows 资源管理器解压变成乱码、以及附带 __MACOSX 垃圾目录的问题！
console.log('5/5 压缩生成 Windows 标准 UTF-8 便携版压缩包 (.zip)...');
const pyZipScript = `
import os, sys, zipfile
app_dir, out_zip = sys.argv[1], sys.argv[2]
parent_dir = os.path.dirname(app_dir)
if os.path.exists(out_zip):
    os.remove(out_zip)
with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for root, dirs, files in os.walk(app_dir):
        dirs[:] = [d for d in dirs if d != '__MACOSX']
        for name in files:
            if name in ('.DS_Store', 'Thumbs.db'):
                continue
            full_path = os.path.join(root, name)
            rel_path = os.path.relpath(full_path, parent_dir).replace(os.sep, '/')
            zi = zipfile.ZipInfo.from_file(full_path, arcname=rel_path)
            zi.compress_type = zipfile.ZIP_DEFLATED
            # 显式标记 UTF-8 编码位 (0x800)，确保 Windows 10/11 资源管理器、WinRAR、7-Zip 解压中文 100% 不乱码
            if not rel_path.isascii():
                zi.flag_bits |= 0x800
            with open(full_path, 'rb') as fp:
                zf.writestr(zi, fp.read(), compress_type=zipfile.ZIP_DEFLATED)
`;
execFileSync('python3', ['-c', pyZipScript, appDir, outZip], {
  stdio: 'inherit',
});

const sizeMb = (fs.statSync(outZip).size / (1024 * 1024)).toFixed(1);
console.log(`\n✅ Windows x64 便携版打包完成（${sizeMb} MB）：`);
console.log(`   解压目录：${appDir}`);
console.log(`   便携压缩包：${outZip}\n`);
