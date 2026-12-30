// The front page of code.flisk.si. The hosted app keeps the domain; wrangler.toml sends only "/", "/sign-in", "/signin" and
// "/site/*" here. fetch(request) from a route goes on to the app behind it. Removing these routes undoes all of this.
// The app's sign-in page is one bare link. This shows the same link with what comes before and after it.
const signinPage = (link) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in: Flisk Code</title>
<link rel="icon" type="image/svg+xml" href="/site/media/icon.svg">
<link rel="stylesheet" href="https://flisk.si/assets/fonts/flisk-sans.css?v=1">
<link rel="stylesheet" href="/site/site.css">
</head>
<body class="signin">
<main>
<a class="brand" href="/"><img src="/site/media/icon.svg" width="32" height="32" alt="">Flisk Code</a>
<h1>Code in your <span class="px">browser.</span></h1>
<ol>
<li><b>Sign in</b> with your GitHub account.</li>
<li><b>Describe a task</b> in plain words. It works in its own cloud folder, not on your computer.</li>
<li><b>Say yes or no</b> to each change and command.</li>
</ol>
<p>The browser version is open to invited accounts for now. The Mac app is open to everyone.</p>
<div class="acts"><a class="btn" href="${link}">Sign in with Flisk</a><a class="btn alt" href="/#install">Get the Mac app</a></div>
</main>
</body>
</html>`
const SIGNIN_CSP = "default-src 'none'; style-src 'self' https://flisk.si; font-src 'self' https://raw.githubusercontent.com; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

async function signin(app) {
  if (app.ok) return new Response(null, { status: 302, headers: { location: '/', 'cache-control': 'no-store' } }) // signed in already
  const html = await app.clone().text()
  const link = /href="(https:\/\/login\.flisk\.si\/start\?[^"<>]*)"/.exec(html)?.[1] // stays escaped, as the app wrote it
  if (app.status !== 401 || !link) return app
  const headers = new Headers(app.headers) // keeps the cookie the sign-in needs
  headers.delete('content-length')
  headers.set('content-security-policy', SIGNIN_CSP)
  return new Response(signinPage(link), { status: 200, headers })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname !== 'code.flisk.si') return Response.redirect('https://code.flisk.si/', 301); // moved for good
    // The app's own sign-in page (it sets the cookie its sign-in needs).
    if (url.pathname === '/signin') return Response.redirect('https://code.flisk.si/sign-in', 301); // the old address
    if ((url.pathname === '/auth/start' || url.pathname === '/sign-in')) return signin(await fetch(new Request(new URL('/', url), request)));
    // Someone signed in gets the app. The app says 401 to everyone else, who gets the website.
    if (url.pathname === '/' && /__Host-hx/.test(request.headers.get('cookie') || '')) {
      const app = await fetch(request);
      if (app.status !== 401) return app;
    }
    return env.ASSETS.fetch(request);
  },
};
