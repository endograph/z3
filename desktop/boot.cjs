// Z3's entry point: gives the stock T3 Code desktop app its own identity, then
// runs T3's own main process unchanged. identity.mjs puts this file in app.asar
// and points package.json's `main` at it, keeping the original as `z3Main`.
//
// Vanilla T3 Code can run beside Z3 because nothing they write is shared: Z3 has
// its own Electron profile and T3 home. That home holds only the app's settings
// and saved connections. Threads belong to a T3 server both apps connect to.
//
// Unchanged on purpose: the renderer's origin (t3code://app), which servers and
// sign-in trust, and package.json's `name`, which names the keychain item that
// encrypts saved connections. So a copied profile keeps working.
"use strict";
const os = require("node:os");
const path = require("node:path");
const { app, dialog, ipcMain, Menu } = require("electron");

const NAME = "Z3";
const SCHEME = "z3";
const root = path.resolve(__dirname);

process.env.T3CODE_HOME = process.env.Z3_DESKTOP_HOME || path.join(os.homedir(), ".t3", "z3-app");
const profile =
  process.env.Z3_DESKTOP_PROFILE ||
  path.join(os.homedir(), "Library", "Application Support", "z3");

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
    args[1] = args[1].replace(/^z3:/i, "t3code:");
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

// The sidebar's wordmark is drawn, not named. If upstream changes it, it shows T3 Code again.
const WORDMARK = 'a svg[aria-label="T3"]';
const WORDMARK_CSS = `${WORDMARK} { display: none }
${WORDMARK} + span { font-size: 0; color: inherit; overflow: visible; text-box: normal; padding: 0 }
${WORDMARK} + span::before { content: "${NAME}"; font-size: 0.875rem; font-weight: 700 }`;
app.on("web-contents-created", (_event, contents) => {
  contents.on("dom-ready", () => {
    if (contents.getURL().startsWith("t3code://app")) contents.insertCSS(WORDMARK_CSS).catch(() => {});
  });
});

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
