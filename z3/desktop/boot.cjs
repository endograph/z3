// Give Z3 its own Electron profile and T3 home before loading the original entry point.
// Keep the renderer origin and keychain name so trusted connections survive a profile copy.
"use strict";
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell } = require("electron");

const NAME = "Z3";
const SCHEME = "z3";
const RELEASES = "https://github.com/endograph/z3/releases";
const root = path.resolve(__dirname);

process.env.T3CODE_HOME = process.env.Z3_DESKTOP_HOME || path.join(os.homedir(), ".t3", "z3-app");
const profile =
  process.env.Z3_DESKTOP_PROFILE || path.join(os.homedir(), "Library", "Application Support", "z3");

const setPath = app.setPath.bind(app);
app.setPath = (name, value) => setPath(name, name === "userData" ? profile : value);

const setName = app.setName.bind(app);
app.setName = () => setName(NAME);

const setAboutPanelOptions = app.setAboutPanelOptions.bind(app);
app.setAboutPanelOptions = (options) => setAboutPanelOptions({ ...options, applicationName: NAME });

// t3code:// links stay with vanilla; z3:// ones reach T3's handlers as t3code://.
const setAsDefaultProtocolClient = app.setAsDefaultProtocolClient.bind(app);
app.setAsDefaultProtocolClient = () => setAsDefaultProtocolClient(SCHEME);
const emit = app.emit.bind(app);
app.emit = (event, ...args) => {
  if (event === "open-url" && typeof args[1] === "string") {
    // Stock Electron only forwards pairing and prompt links to the patched renderer.
    args[1] = args[1].startsWith("z3://attest#")
      ? "t3code://pair?pairingUrl=" + encodeURIComponent(args[1])
      : args[1].replace(/^z3:/i, "t3code:");
  }
  return emit(event, ...args);
};

// T3 writes its own name into menus and message boxes.
const brand = (text) =>
  typeof text === "string" ? text.replace(/T3 Code(?: \((?:Nightly|Beta|Alpha)\))?/g, NAME) : text;
const brandItems = (items) =>
  items.map((item) => {
    if (item.constructor?.name === "MenuItem") return item;
    const branded = { ...item };
    if (item.label) branded.label = brand(item.label);
    if (Array.isArray(item.submenu)) branded.submenu = brandItems(item.submenu);
    return branded;
  });
const buildFromTemplate = Menu.buildFromTemplate.bind(Menu);
Menu.buildFromTemplate = (template) => buildFromTemplate(brandItems(template));
const showMessageBox = dialog.showMessageBox.bind(dialog);
dialog.showMessageBox = (...args) => {
  const options = args.pop();
  return showMessageBox(...args, {
    ...options,
    message: brand(options.message),
    detail: brand(options.detail),
    ...(options.buttons ? { buttons: options.buttons.map(brand) } : {}),
  });
};
const showErrorBox = dialog.showErrorBox.bind(dialog);
dialog.showErrorBox = (title, content) => showErrorBox(brand(title), brand(content));

// The recovery page and the permission helper are pages in a data: URL, in the user's language.
const PAGE = "data:text/html;charset=utf-8,";
const loadURL = BrowserWindow.prototype.loadURL;
BrowserWindow.prototype.loadURL = function (url, ...args) {
  const page =
    typeof url === "string" && url.startsWith(PAGE)
      ? PAGE + encodeURIComponent(brand(decodeURIComponent(url.slice(PAGE.length))))
      : url;
  return loadURL.call(this, page, ...args);
};
// The helper shows T3's own copy of the app icon. identity.mjs puts Z3's in Resources.
const createFromPath = nativeImage.createFromPath.bind(nativeImage);
nativeImage.createFromPath = (file) =>
  createFromPath(
    /[\\/]prod-resources[\\/]icon\.png$/.test(file)
      ? path.join(process.resourcesPath, "z3-icon.png")
      : file,
  );
// Where T3 offers its own app, which would replace this one.
const openExternal = shell.openExternal.bind(shell);
shell.openExternal = (url, ...args) =>
  openExternal(
    /^https:\/\/(?:github\.com\/pingdotgg\/t3code\/releases|t3\.codes\/download)\b/.test(url)
      ? RELEASES
      : url,
    ...args,
  );

// The name the UI shows. If upstream renames the channel, the UI says T3 Code again.
const on = ipcMain.on.bind(ipcMain);
ipcMain.on = (channel, listener) => {
  if (channel !== "desktop:get-app-branding") return on(channel, listener);
  return on(channel, (event, ...args) =>
    listener(
      new Proxy(event, {
        get: (target, key) => {
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
        set: (target, key, value) =>
          Reflect.set(
            target,
            key,
            key === "returnValue" && value && typeof value === "object"
              ? { ...value, baseName: NAME, displayName: NAME }
              : value,
          ),
      }),
      ...args,
    ),
  );
};

require(path.join(root, require(path.join(root, "package.json")).z3Main));
