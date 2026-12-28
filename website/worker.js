// The front page of code.flisk.si. The hosted app keeps the domain; wrangler.toml sends only "/", "/signin" and
// "/site/*" here. fetch(request) from a route goes on to the app behind it. Removing these routes undoes all of this.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname !== 'code.flisk.si') return Response.redirect('https://code.flisk.si/', 301); // moved for good
    // The app's own sign-in page (it sets the cookie its sign-in needs).
    if (url.pathname === '/signin') return fetch(new Request(new URL('/', url), request));
    // Someone signed in gets the app. The app says 401 to everyone else, who gets the website.
    if (url.pathname === '/' && /__Host-hx/.test(request.headers.get('cookie') || '')) {
      const app = await fetch(request);
      if (app.status !== 401) return app;
    }
    return env.ASSETS.fetch(request);
  },
};
