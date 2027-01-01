/**
 * The pages people see in their browser while they sign in. They look like `StandalonePage` in
 * apps/web, whose components and stylesheet a Worker of one file cannot load.
 */

// apps/web/public/z3-mark.svg, sized as in `StandalonePageHeader`.
const MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-22 -4 108 72" width="66" height="44" role="img" aria-label="Z3"><defs><path id="z3" d="M-8 30.5 C4.5 30.0 13.5 25.5 21.5 16.5 C26.2 11.2 33.8 10.2 38.2 13.0 C42.4 15.7 41.8 21.4 36.2 25.0 C33.2 26.9 29.8 28.0 26.8 28.8 C35.5 29.2 41.8 34.0 39.8 42.2 C37.8 50.2 28.5 54.4 21.6 52.6 C16.0 51.1 16.4 44.6 23.4 40.4 C32.5 35.0 47.0 31.8 72 31.5"/><filter id="halo" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="3"/></filter><filter id="near" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation=".85"/></filter></defs><g fill="none" stroke-linecap="round" stroke-linejoin="round"><use href="#z3" stroke="#2698FF" stroke-width="7.2" opacity=".52" filter="url(#halo)"/><use href="#z3" stroke="#4BB5FF" stroke-width="4.6" opacity=".82" filter="url(#near)"/><use href="#z3" stroke="#7AD0FF" stroke-width="3.2"/><use href="#z3" stroke="#F4FAFF" stroke-width="1.2"/></g></svg>`;

const STYLE = `:root{color-scheme:light dark;--background:#fcfcfc;--card:#fff;--foreground:#18181b;--muted:#71717b;--border:#e4e4e7;--primary:oklch(.488 .217 264)}
@media(prefers-color-scheme:dark){:root{--background:#000;--card:#111;--foreground:#f5f5f5;--muted:#a1a1a1;--border:rgb(255 255 255/8%);--primary:oklch(.571 .21 264)}}
*{box-sizing:border-box;margin:0}
[hidden]{display:none!important}
body{min-height:100dvh;display:flex;align-items:safe center;justify-content:center;padding:40px 16px;background:var(--background);color:var(--foreground);font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:576px;padding:24px;border:1px solid var(--border);border-radius:16px;background:var(--card);box-shadow:0 8px 24px rgb(0 0 0/5%)}
svg{display:block;margin:-8px 0 -8px -12px}
svg~* h1,svg~h1{margin-top:24px}
h1{font-size:20px;line-height:1.25;font-weight:600}
p{margin-top:8px;color:var(--muted);overflow-wrap:anywhere}
b{color:var(--foreground);font-weight:500}
a{color:var(--primary)}
button{width:100%;height:44px;margin-top:24px;border:0;border-radius:8px;background:var(--primary);color:#fff;font:inherit;font-size:16px;font-weight:500;cursor:pointer}
button+button{margin-top:8px;border:1px solid var(--border);background:transparent;color:var(--foreground)}
button:hover{opacity:.9}
button:focus-visible{outline:2px solid var(--primary);outline-offset:2px}`;

// The app opens over this page, which the browser leaves as it was. So the page says what is next.
const SCRIPT = `document.querySelector("form").addEventListener("submit",()=>{document.getElementById("confirm").hidden=true;document.getElementById("sent").hidden=false;document.title=document.querySelector("#sent h1").textContent})`;

const sourceHash = async (source: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
};

/** Whose sign-in the pages are for. Another service than Z3's own names itself and shows no mark. */
const Z3 = "Z3";
export const serviceName = (env: { readonly SERVICE_NAME?: string }) =>
  env.SERVICE_NAME?.trim() || Z3;

export const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export async function page(
  title: string,
  body: string,
  init: {
    readonly status?: number;
    /** Where forms may lead besides here. False leaves the limit out. */
    readonly formAction?: string | false;
    readonly script?: string;
    readonly service?: string;
  },
) {
  const policy = [
    "default-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    ...(init.formAction === false
      ? []
      : [`form-action 'self'${init.formAction === undefined ? "" : ` ${init.formAction}`}`]),
    `style-src ${await sourceHash(STYLE)}`,
    ...(init.script === undefined ? [] : [`script-src ${await sourceHash(init.script)}`]),
  ];
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body><main>${(init.service ?? Z3) === Z3 ? MARK : ""}${body}</main>${init.script === undefined ? "" : `<script>${init.script}</script>`}</body></html>`,
    {
      status: init.status ?? 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": policy.join("; "),
      },
    },
  );
}

export const messagePage = (status: number, title: string, detail: string, service = Z3) =>
  page(title, `<h1>${title}</h1><p>${detail}</p>`, { status, service });

/** Asks someone to confirm, and once they did, sends them back to the app that asked. */
export const confirmPage = (input: {
  readonly service: string;
  readonly email: string;
  readonly to: string;
  readonly device: string;
  readonly csrf: string;
  /** Where the finished sign-in goes: the scheme of an installed app, or the origin of a page. */
  readonly target: string;
}) => {
  const title = `Confirm ${escape(input.service)} sign-in`;
  return page(
    title,
    `<div id="confirm"><h1>${title}</h1><p>Sign in as <b>${escape(input.email)}</b> to <b>${escape(input.to)}</b> on <b>${escape(input.device)}</b>.</p><p>Only continue if you requested this sign-in.</p><form method="post"><input type="hidden" name="csrf" value="${input.csrf}"><button>Confirm sign-in</button></form></div><div id="sent" role="status" hidden><h1>Continue in the app</h1><p>If your browser asks, let it open the app. You can close this tab once you are in.</p><p>The app did not open? Go back to it and start the sign-in again.</p></div>`,
    {
      service: input.service,
      formAction: input.target,
      ...(input.target.startsWith("https:") ? {} : { script: SCRIPT }),
    },
  );
};

/** Asks someone whether a site may learn who they are. Either answer goes back to that site. */
export const authorizePage = (input: {
  readonly service: string;
  readonly email: string;
  /** The address of the site that asks. */
  readonly client: string;
  readonly csrf: string;
  /** Asks for an email again, and leads back here. */
  readonly otherEmail: string;
}) => {
  const title = `Confirm ${escape(input.service)} sign-in`;
  return page(
    title,
    `<div id="confirm"><h1>${title}</h1><p>Sign in to <b>${escape(input.client)}</b> as <b>${escape(input.email)}</b>? That site will learn your email address.</p><p>Only continue if you started this sign-in yourself and know the address of the site.</p><form method="post"><input type="hidden" name="csrf" value="${input.csrf}"><button name="answer" value="confirm">Confirm sign-in</button><button name="answer" value="cancel">Cancel</button></form><p><a href="${escape(input.otherEmail)}">Use another email</a></p></div><div id="sent" role="status" hidden><h1>Continue where you started</h1><p>If your browser asks, let it open the app. You can then close this tab.</p><p>Nothing happened? Go back to where you started and sign in again.</p></div>`,
    {
      service: input.service,
      // Chrome applies it to every hop after the form, and the site may go on into an app.
      formAction: false,
      script: SCRIPT,
    },
  );
};
