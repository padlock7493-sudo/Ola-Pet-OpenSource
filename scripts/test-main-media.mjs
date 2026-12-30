import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadMainModule(name, electronMock) {
  const filename = path.join(root, "apps/desktop/dist/electron-main", `${name}.js`);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module,
    exports: module.exports,
    Buffer,
    require: (specifier) => specifier === "electron" ? electronMock : requireBuiltin(specifier)
  }, { filename });
  return module.exports;
}

function requireBuiltin(specifier) {
  if (specifier === "node:fs") return fs;
  if (specifier === "node:path") return path;
  throw new Error(`Unexpected dependency: ${specifier}`);
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ola-pet-media-"));
const sourcePath = path.join(userData, "chosen.png");
const avatarPath = path.join(userData, "profile/avatar.png");
fs.writeFileSync(sourcePath, Buffer.from("test image"));

let cropRect;
let resizeOptions;
let fileSelection = { canceled: false, filePaths: [sourcePath] };
const profileElectron = {
  app: { getPath: () => userData },
  dialog: { showOpenDialog: async () => fileSelection },
  nativeImage: {
    createFromPath: (filename) => {
      if (filename === avatarPath) {
        return { isEmpty: () => false, toDataURL: () => "data:image/png;base64,YXZhdGFy" };
      }
      return {
        isEmpty: () => false,
        getSize: () => ({ width: 800, height: 400 }),
        crop: (rect) => {
          cropRect = rect;
          return {
            resize: (options) => {
              resizeOptions = options;
              return { toPNG: () => Buffer.from("avatar") };
            }
          };
        }
      };
    }
  }
};
const profile = loadMainModule("profile", profileElectron);
const store = {
  avatarAsset: null,
  getProfile() { return { avatar_asset: this.avatarAsset }; },
  setAvatarAsset(value) { this.avatarAsset = value; }
};

try {
  assert.equal(profile.normalizeProfileName("  Ola  ", "昵称"), "Ola");
  assert.equal(profile.normalizeProfileName("小熊猫呀", "昵称"), "小熊猫呀");
  assert.throws(() => profile.normalizeProfileName("Panda", "昵称"), /最多 4 个字符/);
  assert.throws(() => profile.normalizeProfileName("  ", "昵称"), /不能为空/);
  assert.throws(() => profile.normalizeProfileName("Ola🐼", "昵称"), /仅支持/);
  assert.equal(profile.getAvatarDataUrl(store), null);

  assert.equal(await profile.chooseAvatar(null, store), true);
  assert.equal(store.avatarAsset, "profile/avatar.png");
  assert.equal(cropRect.x, 200);
  assert.equal(cropRect.y, 0);
  assert.equal(cropRect.width, 400);
  assert.equal(cropRect.height, 400);
  assert.equal(resizeOptions.width, 512);
  assert.equal(resizeOptions.height, 512);
  assert.equal(fs.readFileSync(avatarPath, "utf8"), "avatar");
  assert.match(profile.getAvatarDataUrl(store), /^data:image\/png/);

  profile.resetAvatar(store);
  assert.equal(store.avatarAsset, null);
  assert.equal(fs.existsSync(avatarPath), false);
  fileSelection = { canceled: true, filePaths: [] };
  assert.equal(await profile.chooseAvatar(null, store), false);
} finally {
  fs.rmSync(userData, { recursive: true, force: true });
}

const dataUrl = name => "data:image/png;base64," + Buffer.from(name).toString("base64");
const validDataUrl = dataUrl("panel");
const sizes = {
  panel: { width: 1080, height: 582 },
  daily: { width: 1536, height: 1024 },
  annual: { width: 1080, height: 1440 },
  wrong: { width: 1000, height: 582 }
};
const share = loadMainModule("share-card", {
  nativeImage: {
    createFromBuffer: (bytes) => ({
      isEmpty: () => false,
      getSize: () => sizes[bytes.toString()]
    })
  }
});
assert.throws(() => share.decodeShareCard("data:image/jpeg;base64,dmFsaWQ="), /Invalid share image/);
assert.throws(() => share.decodeShareCard("data:image/png;base64,"), /size is invalid/);
for (const name of ["panel", "daily", "annual", "wrong"]) {
  for (const annual of [false, true]) {
    const decode = () => share.decodeShareCard(dataUrl(name), annual);
    if (name !== "wrong" && annual === (name === "annual")) {
      assert.equal(decode().isEmpty(), false);
    } else {
      assert.throws(decode, /dimensions are invalid/);
    }
  }
}

let resizeSize;
const sender = {
  id: 7,
  isDestroyed: () => false,
  capturePage: async () => ({
    isEmpty: () => false,
    resize: (size) => {
      resizeSize = size;
      return { toDataURL: () => validDataUrl };
    }
  })
};
const panelWindow = { isDestroyed: () => false, webContents: { id: 7 } };
await assert.rejects(
  share.capturePanelShareCard({ ...sender, id: 8 }, panelWindow),
  /only available from the stats panel/
);
assert.equal(await share.capturePanelShareCard(sender, panelWindow), validDataUrl);
assert.equal(resizeSize.width, 1080);
assert.equal(resizeSize.height, 582);

console.log("Main profile and share boundaries passed");
