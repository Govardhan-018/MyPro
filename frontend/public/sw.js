/*
 * MyPro service worker — Web Push (Phase 6.2) and offline launch.
 *
 * Push: receives a notification when no tab is open.
 *
 * Offline launch: downloaded books are useless if the app itself cannot open
 * without a connection (on the web, and in the Android app, whose WebView
 * loads the deployed site). The cache is shaped to avoid stale-bundle bugs:
 *
 *  - Pages (navigations) are NETWORK-FIRST. Online you always get the newest
 *    deploy; the cached copy is only used when the network fails.
 *  - Built assets under /assets/ have content hashes in their names, so they
 *    never change — CACHE-FIRST is exactly right, and an old page always finds
 *    its own matching bundle.
 *  - Other same-origin static files (logos, animation data) are
 *    stale-while-revalidate. Fonts from Google are cached the same way.
 *  - API calls go to other origins and are never cached — data freshness is
 *    the outbox's and the app's job, not the worker's.
 */

const SHELL_CACHE = 'mypro-shell-v1';
const ASSET_CACHE = 'mypro-assets-v1';
const KEEP = new Set([SHELL_CACHE, ASSET_CACHE]);
/** Old hashed bundles accumulate across deploys; keep the newest this many. */
const MAX_ASSETS = 80;

/* Take over without waiting for every tab to close, so a fresh deploy's
 * worker is the one handling pushes. */
async function precache() {
  const shell=await caches.open(SHELL_CACHE);
  const page=await fetch('/',{cache:'reload'});
  if(!page.ok)throw new Error('Shell unavailable');
  const res=await fetch('/asset-manifest.json',{cache:'reload'});
  if(!res.ok)throw new Error('Asset manifest unavailable');
  const files=await res.json();
  const assets=await caches.open(ASSET_CACHE);
  await Promise.all(files.map(async file=>{
    const path='/'+file;
    if(!await assets.match(path,{ignoreVary:true}))await assets.add(path);
  }));
  // Publish a new shell only when all matching assets are durable.
  await shell.put('/asset-manifest.json',new Response(JSON.stringify(files)));
  await shell.put('/',page);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precache().then(() => self.skipWaiting()),
  );
});
self.addEventListener('activate', (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => /^mypro-(shell|assets)-v\d+$/.test(k) && !KEEP.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  ),
);

async function trimAssets() {
  const cache = await caches.open(ASSET_CACHE);
  const keys=await cache.keys();
  const manifest=await (await caches.open(SHELL_CACHE)).match('/asset-manifest.json');
  // Old installations can lack a manifest. Do not evict their only shell.
  if(!manifest)return;
  const keep=new Set((await manifest.json()).map(f=>'/'+f));
  const old=keys.filter(r=>!keep.has(new URL(r.url).pathname));
  for(const request of old.slice(0,Math.max(0,keys.length-MAX_ASSETS)))await cache.delete(request);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Audio and authenticated relay responses must never enter the shell cache.
  if (request.headers.has('Range') || request.destination === 'audio' || /\/podcast-(audio|source)(?:\/|$)/.test(url.pathname)) return;
  // Never cache authenticated data even if the API is later hosted on this origin.
  if (request.headers.has('Authorization') || /\/(?:api|auth)(?:\/|$)/i.test(url.pathname)) return;
  const sameOrigin = url.origin === self.location.origin;
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!sameOrigin && !isFont) return;

  // App navigations: network first, but do not wait indefinitely for a
  // captive portal or radio with no internet. Keep the current HTTPS origin.

  if (request.mode === 'navigate') {
    event.respondWith(
      (async()=>{
        const hit=await caches.match('/',{ignoreVary:true});
        if(!hit)return fetch(request);
        const controller=new AbortController();
        const timeout=setTimeout(()=>controller.abort(),3500);
        try{
          const response=await fetch(request,{signal:controller.signal});
          return response.ok?response:hit;
        }catch{return hit;}
        finally{clearTimeout(timeout);}
      })()
        .then((response) => {
          if(!response.ok) return caches.match('/',{ignoreVary:true}).then(hit=>hit||response);
          // Install/update owns the atomic shell+manifest. A network navigation
          // must not cache HTML for a half-downloaded deploy.
          return response;
        })
        .catch(async () => (await caches.match('/', { ignoreVary: true })) || Response.error()),
    );
    return;
  }

  // Hashed build output: immutable, so the cache is always right.
  if (sameOrigin && url.pathname.startsWith('/assets/')) {
    event.respondWith(
      // ignoreVary: a module script is requested with an Origin header the
      // precached copy was stored without; the bytes are identical.
      caches.match(request, { ignoreVary: true }).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              void caches
                .open(ASSET_CACHE)
                .then((cache) => cache.put(request, copy))
                .then(trimAssets);
            }
            return response;
          }),
      ),
    );
    return;
  }

  // The worker itself and dev-server internals are never cached.
  if (sameOrigin && (url.pathname === '/sw.js' || url.pathname.startsWith('/@') || url.pathname.startsWith('/src/'))) return;

  // Only public static resources, not arbitrary same-origin GET responses.
  if (sameOrigin && !url.pathname.startsWith('/ocr-assets/') && !['image','style','font','script','worker','manifest'].includes(request.destination) && !/\.(?:woff2?|ttf|wasm|mjs|js|css|png|svg|ico|webp|lottie-data)$/i.test(url.pathname)) return;
  // Everything else static: serve the cached copy, refresh it behind.
  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const hit = await cache.match(request, { ignoreVary: true });
      const refresh = fetch(request)
        .then((response) => {
          if (response.ok || response.type === 'opaque') void cache.put(request, response.clone());
          return response;
        })
        .catch(() => hit || Response.error());
      return hit || refresh;
    }),
  );
});

/* Quick actions by notification kind, mirroring the in-app controls. The
 * Android shade renders these as tappable buttons; `resume` carries a
 * dedicated deeplink so "Resume" lands on the exact book/episode. */
const KIND_ACTIONS = {
  habit_nudge: [{action:"done",title:"Mark done"},{action:"snooze",title:"Snooze 10 min"}],
  ledger_nudge: [{action:'done',title:'Mark done'},{action:'snooze',title:'Snooze 10 min'}],
  reading: [{ action: 'resume', title: 'Resume' }],
  podcast: [{ action: 'resume', title: 'Resume' }],
  schedule: [{ action: 'open', title: 'Open MyPro' }],
  medication: [{ action: 'open', title: 'Open MyPro' }],
};

// Local compact artwork. No external fetching, personal data, or generated AI imagery.
const NOTIFICATION_ART = {"payable":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAAD5UlEQVR42u2da0hTYRjH/zva3NZmZlpKaUY37KJIhNXKbkSWdhECy6JZ0AdDMFCEiCAqISiMsMuXovpgENUosQsGmaWYsyyVtGyFqcumTrPp3Fa6PgjF6cx2Oc6O2/P/+Oy87979+D/v+7wvZ+eI4Kb6blTZ4EWSp8WL3Gkn8mVoowFTROD4gWQIHr/fzhA8fhAZgscPIkPw+EFkCB4/iAzB4weRIXj8IDKEg58Ych8/F5IDR8OBJPclovQlBxJAAkgASQSQABJAn5T/WH9h+ftaVDbVeaTv0MDJSF+d7L0AbTYbjt+5jE8dOo/0n52027tTuLThlcfgScUB2KXc6N1buVaDHvrebrufGc0mtBn0eNb4Gk8ba2CzsYclmSDGmT1ZCFEE2W2vkMowP3wm7YUBoK5Fi4wrpziwlfNicP3gMVqFHSkmcg4KM09AKpaw4hVNdSh/X0sAnVFUaDiyElM5cbXmiW+XMf2WAfT0G526dsW8GPgxDAaHhn7HXmjfoq27w+71fgyD8KAQ754DM6+exqPaSo/0nRSnxDlVtvemcFt3Bx7XV3ms//1rt3p3Cr/TNSM5bqVLbao/NeBLTxcrtm7hUigkUlZs6qRgxEbOpTLmb6WdPwqN9i0rpjl5DcHyQFqFHcny4wfqW7SsWLA8UDDwBA+wsOIhBqwWViwhOo7qQGdU1liDM8WF7PlGJIIqIVlQ4/QX0mBMFjPefG7CnaonKKp5ztkPqxKSsDhitm8D3JCXCaPZxIVnNcNkMY/YbuuSVTi8TSW4TBlzgF3Gb3YBjqQZwVORtWknUpauEeRU4w8BK2LKNFzYl4sFM2YJdoxjDnBOWAT6/nKg9edPGPp6OfFWgx4p+bnIS83Ajvh1ggQoqEK6ubMdak0prpYVY8BqZq2+Bek5SIxdTgCdUaOuGXsvHkNP//ffMalYgvu5+YgMCaM60JGip0ehID0HjOjPH4UGrGYcuXlJcGMVbCG9bO4ipCkTWbHKD/UeOwrzyq3coc27oJDIWLGzD26wDlgJ4D8UJJPjwPrtrNhHvQ5Fr54RQGelSkhCkEzOil0ouSUYFwoe4MQAKeekubmzHfdelhFAPi48X3ILg0ODBNBdF7Z0fcVdAbhw3NzeZn8uvP3fXThuAE4MkGLfmi0cF6qrnxJAPi68+J9dOK4AyiUyjgtbDXqoNaV0mDBeRfdIE0ACSAAJIIkAEkACSABJ7gB098mNpOHnC5IDKYUFAJDS2L30JQeOZgqTC113H8eBBNE1eHZTmCA6D2/EOZAgOs+EcbUBwXOhDiSIjhkwfDvwZXgAvYyAt2ncdhe9DmNYvwCdYX0u9BG4hgAAAABJRU5ErkJggg==","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAACDklEQVR42u3Yv29NYRzH8c9Xm1RoKyoMBqHSuZEQgxikaYLYWKloYjCb6Ng/gMRuQQw2i0QkJgOjwY+0MZAKIkEqDG0/BndonjyX57o9p9fp+zU+99e57/t97jn3SgAAAAAAAAAAAACqFXW/oO1JSRMVPf37iLje2E/Ldth+6epcafS42z5VYbzvtkcavYVtj0ra3ebmbZL2STou6WTm2H5IOivpQ5vHf42I53wr/w59yPa7zJQ9pE55xDHbi5mIk9Qpj3g5E/D2Rr+MGZK0o/Du2yU9k9S3am1B0pE291+OiLdNn6p7FZ6J7zb9LLxX0lwyUWvpcEQ8rfM99df8gY1L6nRKjkrak6zdl/QtWVuoO97/suUfZ7bqTsqUxdvc+oWx2sdeOsZNPd7wkqQtydoDRqts+k7Y/plM34rtg9RpH23Q9oTtW61YqWu9dszrcSH9qvXHQWqrpME/PPSOpKmIWNroU/alw4vjN7bPsT//LeC87QO9/H7WYws/kTScLA9I2pVZl6QlSRcj4ibj9/e4Y7ZnM39jrdg+Q6HykOO2PyURF23vp055xGO2l5OIjyjTWcQbmRPLacqUBxzJnLVf2O6jTnnEq5kp5Lqwg4BDtj8nAV8zhd1P4RRlupvCOdv91OluCs9ThimsNeJMZgovUKY84HBmCueZwu6ncJoyAAAAAAAAAAAAAIAq/AKrSsUsmEgIFwAAAABJRU5ErkJggg=="],"receivable":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAACGklEQVR42u3dO0sjURjG8WfOCrK4CxZuY7NYidhaeO2EiEYtrRZdd2uJNvshxMtHMCyCWkfQXgJWgo0XLFYRFLdR2BCNty1EG406c0JyzuT/dMMwIfnxvHMmgcwEipjZvcy9YpSp5mQQ5bigmtFKgRkAZwdpwLP77AY8O0QDnh2iAc8O0YBnh2jAs0M04NkhGjjsYmifXQtpYCkaSKInYHxpIIAAAkgABBBAAAmAAAIIIAEQQADLmvxFTksTMzrdPQQwCt5yalZHW/taTs3pZOcPgGHxzg6OJUlXubxWJuf17+85gGHxHtM20qtPX+oBjILXNT6oru9JRtgXPO8AXcPzCtBFPEmq8Rmv+8egOseSFX1vBrwYA7qOV/YRvr4s6Oaq8LRdW/dRpuaDt3hlB8wuZLS5uP60PTKX0te2Fm/xnFxEiuMNqXNswLnTjAEvJoA+4jkD6CueE4A+41V8ESmG1/NzWB2j/V58xawo4Nr0bxVyl97iVXyEfcdzahX2Ec+pC+lselXZ9OqL+/p+fVNroh3A13J7fVN03/3dHSMsSQ1NjYpbytrA1kS78hc5bWc2Qh1X+7nOWUD+aBOnHxMABJAACCCAABIAAQSwWgCj3rmRPNxfkAYywg4AMsbRxpcGlnKEaWH49j1rIIjh8F4cYRDfj1f0HAji+01M2APAC3EdCOLbBsb2BaoZT+JhBNalidwuHofxkP98ZjhVMRMOEwAAAABJRU5ErkJggg==","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAAA/ElEQVR42u3Wv00DMRiHYZs/QkpBAx1D0MAGrJGOMUIooGAP5kCsQMMcQEf3owhFFBFCrgj26XkkV6eT7l7Z8lcKAAAAAAAAAADAWCU5SfKc5EKNYfFesvCe5FKVYfGyFPFMnWHxkuRWHfHEE088/hJvro544u0yyCTJ6dI6FG+7gA8rMa56j3fQ4rEtpTyVUs5XHs1rrXetfe+eeCMJ2GO8ZgL2Gq+JgD3Ha+ESWRfvptZ6bxLePMZ8/DCqzHr6p/8+wse977yWxpguj21LAWdJPtesqUtks6Nfnu3bgQuvY7sYd7oDa62P33Pf9ZavvplhAAAAAAAAAKBDX97ixCs6GpqvAAAAAElFTkSuQmCC"],"habit":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAADgUlEQVR42u3dXUhTcRgG8OeczU2HM52Q2qdWVmqllbbSNIrAkqykCCSSuiiCPqALIwi66iqDLoqIiCiKiqCEPqC6SFsfaJpLIvvEDyQjS8TZVm7NdSGdcVI7247omT3P3Xl1Mn973/P/n6NsAkJMee0lH8ZRKqzbhFAeJ/zPaCOBKRBOHaRIPHW/u0g8dYgi8dQhisRThygSTx2iSDx1iCLx1CGK5FAXkd2nrgvZgSPRgUzoETi+7EACEpCADAEJSEACMgQkIAEJyAQTfbg+cZ+3H81VDWi1NaK77Qs8rp+Yuz4PC7cVElApXvcvVB+9iA77B6mmM0QgZUUWRziQ1Jy6KcMDgGX7NyF2WgIBldJUaUNzVYOsll5SMCbdF3aAHQ3v0XDhnqyWlJWKRdvXcBVWivNbD54cvwZff79Ui060IP9gKQRRJKDSivv42BX09br8q1+kASsPl8FoNnEfqBT75fv4+qZNvmjs24TY5ERupBXPe/YPeH3DJqvNXmtFckEmr0SU0tfrwrMT1wGf/w+HlhmTkL2zmJdygaT2dCV+dPdKxxEmIwoObYUuQk9ApbRU29H25NVfm+XNMCfF82aCUlxdDjw/c0tWm7MuF9Pz5mvuuWoSsObkDbidP6TjCVMnYvGOIk1OypicTHraO/HxQR18Ph8W7yiCoPO/js1Vdnx68c7/Cut1yC8vhc6gJyAAvL31FPXn78Ln7Ze6K7VwycCq63Ci/twd2fcvLFuDuJQkzS50ozrCHudP1J+7I+EBQPND/42BurO30edwSseJmbOQvnG5pvepo9qB+kgDxAg9vG6PVOtsakVPeye+d3aj5dFLqW40m5B3YAsgCAT8E0EnIiEjedC9vMcVV+HqcshqS3ZvgCk+RvOXmaO+Ck/OSRtU6275LBvdqdZ0zVyqaQ5wWu68f46lIToK1j0lCJeMOqApPgYJGcnDfj1nVzGi4swE/Fdmrs4esj4lJw0zVi5COGVMAFNWZCE60SKrGc0mLN1bgnDLmGzvRb0Oq45sR6utEV63B4boKExfvgBRlpiwA+R/6Y/HmwkEJCBDQAISkIAMAQlIQAIyBCSghgFDfedGZuD9BdmBHGENAHKMQxtfduBIjjC7MPjuG9SBRAwOb8gRJmLgeMOeA4kYuIkY7AOIF8Q+kIjKBqLaH/A/4wH8MALVTRNyd/HjMAbyG4dTHwuYhcWGAAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAABgElEQVR42u3YvytFYRyA8ffkxt0UBrmZTEj+C7Ib/EwGowz8C0pJBoNdWUxKKbJIVlmMRhmEREp+PJZb93rvce87KNTzGc93Ok/nvO95TwiSJEmSJEmSJEmSJEnSzwIKwCxwAFwBj8CyZdLiFcvhqj0D/dZJC7hFrQnLpMVbyom3apm0eMPAWxTvEGiyTuN43cBtFO8SaLNO2o57GsV7AgaskxZwJWfdG7dMWrwh4COKt2mZtHjtwHUU7wxosU5awJ0o3gPQY5m0eJM5696oZdLilYD7KN6GZdID7kfxLoCiZSqBeoE1YB0oRLOpKN4LMGi1SqAF4LUq0FzVrAO4iQIuWq0SqBV4jwKdVM23o9kRkFnu65HsOWd37QNGomu3QMlqtREPcgKe57y6HtW+CThPY7uWqv+N91En3h3Qaan6EY/rBJy2UOOAM9/E27NOWsDm8t/keNft+m/3kv1ixL4QwlgIoRhCuA8h7GRZdunjJUmSJEmSJEmSJEmSJP0Nn8K3x8Nl0q12AAAAAElFTkSuQmCC"],"calendar":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAAFNElEQVR42u2da2xTZRjH/+e0Xa8ru7S74C7AxnQDReViCG4oIpeQafigQaIkGGM2LyTqBzEmfjFEEz8YNWgEs3jBYMyiEoJInIpblhmmZNlkC5XJtpZ2dt3KLu1uPef4odvbvqFnsnaNK3ueL33f98n/NP31ec7z9snbVkCc9vrX4wpuITvyuFGIRycsZWgLAVMgcImBFAleYq9dJHiJQRQJXmIQRYKXGESR4CUGUSR4iUEUCV5iEEXCkZiJFH2JRSFF4EJEIFn8JlD6UgQSQAJIAMkIIAEkgASQjAASQAK4xEybrAu3//gxgsMDi+JF3lH5BDJyS1IL4JUL38Hv+WtRACyoqEoaQErhxRqBs5a/+j48XHOcza9ePIOmL18DAOx56SSyC9Yw35l392HQ1Ymclfdg1wufsXX35WY0HKsFAGx/9iMsv30L8zUcq4X7cjOW5azEo6+eiqlJaYCCqIFOb4qEvDYt8uQ6A+cTxHBCCILIrWu0em7MXW9GA0FQ1VAVXsoprMgSpieDbC6Hptg4ND3B+RRZDj8qMrcuhSa5MXe9GQ0URVWT1AxLVkv/myO7F00V3vlcHQoqqiiFl2QKW7ILULrhETb3exzobW8AAJRtfgwmq535HL/VIzjshTkzH6s37WXro4NOdP9+GgBQsqEa6dmFzNf9x2mM+pzQmzNQfv/+mJqUBmi1FWF99cuRDXbrKQawvHI/bEV3Mp+rqxHBYS8smcs5jauzkcEo3bSXS0dfXwdGfU4YLFmqGqrC1Eyge2DcNjboQtsPR9l86FpX5J7XUg9XZyObB4e9AICA38Nphgd6uHuer6+DzUd8TgDAZMCvqqFtDG1jKIXjtrzSjXjomQ/ZvKftLJq/egMAsPvFz5F1Wznznf3gAIaudcG+Yh121HzC1j2OFvxcdwgAsO3p95Fftpn5fqk7BLejBVZ7MapfqY+pSWmAokYHgyUz8oR6MxunGdM5n6jRzDQItNy6zmDhxrxGy5oWahqqwrSNuXUt6VVYEESWZrOdFlkKsfQWhMjX0SRpGlAUQBCg0ehUNFoIQuR9l6UQFEWeU5PMKpz8dpYiQ4pqYUWbLE2riebQhOatSekiYsrIRdHabZGNr7cHbkcLAGDF3TthsGRFVehzmBgbgtFqR/Fd29l6wO+B89J5AEDhmgdgzsxnPuel8wj4PUgzWrFq/Z6YmpQGmJFbgi373uSaCbMA1+2o4ZoJvr4OTIwNwWor4jSuzkYGo2LrAS4dzx09iIDfA6PVpqqhIkJVmD6JxG2B6/3o/PULNh/oa2fjvy9+D+/VNjafGB0KNxVGvJzm+j9X2Ljvz58wMtAbaVb43QCAqeCIqoaaCdRMoBSO23JX3Yuqp95h8972Blz49i0A4VMGmfllzNdwvBZ+twO2orV48OB7bL2/uxVNJw4DACqffBt5JRuZr+nEYfR3tyLdVohdz38aU5PSADU6A6z2YjY3Wm1sbM7I43yamVMLGq2eW4++55msOZxPm2Zgn2rUNFSFaRtDzYS4q7AoaqCNOvQjSyGEpsYBADq9CYKoYb7pySAUWbrhQFK0Rptm5JoTockgZFkKH0gymGNqUrqZIMsSpsZHY/qiz7JwfYE5NLNQYjUt1DQpWUQKKrZyFfb/NNMye+qlMBURMgJIAFMBYLy/3EgW/n1BikBK4UUAkNI4vvSlCFzIFKYonH/03RCBBHF+8GKmMEG8eXiq90CCePNMxPkKCN489oEE8b8ZiIleYCnDA+jPCBIOmriji/4OI2z/AqIWVcZ1sIQlAAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAACxklEQVR42u2az2sTURDHv69JWjWVCtKDYEWKHkTBi4InD+KhFkTiwVLwFLwIHgUv/iE9eRBEvAiCaA9FREURFBFyKFKKoBJFBa2pjebHeOgsDoP7kEjSbPx+YMnsfPlu2919M69DAEIIIYQQQgghhBBCCCGEEEIIIYSQbhG6dWERuQRgR5/8nXMhhMWs3cAKgP19cgNPhBDmu3HhIS7C/r+B9wFsNcc5ox112gvNP3H5kvGUnLag+VcRT9fI9+BntEIINbO0fxhtzWltDdsuXzeeutNaSRjxZPoNHGh68QbmRGTUnI+YeLPTkgc65PKbbOy0XNIQI55MbmPYhUl/LOHXAK6Z8wMATml8BUDVaGXdfL8BcNXkJwHManwdwLLRZlX/DGAuxZM9RKQi6yy4/Fn5zSGnPdP8I5efMp4pp81rfvFvPVzC/9lGmjXwH9ktIpfN+UFb89zySoYPE86z19Y8t/Qn9XN7xMNtDLcxrIEd8wDAuDnOG+24015q/qnLzxjPjNPuaX4p4sl0DWyEED6ZpV0z2lenNTVsuvyK8aw4rWGGFmkedmFuYwaUXnThNoCGe2gFjX8CEKMN6+8kqv3J09BrJhRUj3m61oXzPXrLR1K04ciDTfMUOvBkuom8A3DbbXCPaXwTwEejndYO+h7ALZOfADCt8R0dNiRMq/4FwI0UD4cJHCawC5ONqoE7ReSCOT9s4jMicsScjydDBefZZ+KTIrLHnO/Sz20RD4cJHCawBnbMY926JMdFo5WcVtH8c5cvG0/ZaQ81vxzxZLoGroUQlszS/mC0t05LvrVQd3lb86pO+26GFmkedmFuYzhM6LgLNwGsuv9lt2hcA9Ay2ijWv6rRUs2WmqLGq3rNhKLqbQDfUjyZHibkAYylaKMp+VzEU4ysprFB2kjfNV11o6my2BBCCCGEEEIIIYQQQgjJNr8Ae6SJ4tC2SisAAAAASUVORK5CYII="],"health":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAABQElEQVR42u3dsU3DUBQF0P+f0tHBCCiskZaCgg0oWCENO6SloGCBTIBgC8QILABSaigi0UCU+D8rtvC5nQtb9tF9lmXLdi2N2axWX+Uf5WS5rC3r1Smj9YFZweUgA17u2ANeDjHg5RADXg4x4OUQA14OMeDlEANHLqF9uRZqYB8NlPZU46uBAAECFIAAAQIUgAABTiyzse7Y3dNLWb++/Sw/396U87NTDTTCAhAgQIACECBAgAIQ4MA5yoP194/Psnh4POqBXV7My/31lQYaYYAy+DmwJW6oGmEBCBAgQAEIECBAAQhwnPGmkgYCBAhQAAIECFAADgDY+uVG2X5fUAON8AgAjXHb+GpgnyOshd3b96uBELvh/TnCEA/H23kOhHi4SXRdAV6H60CI+w0iu4Ep45XiZwTp0jS3y+8wtvkGMKJ0si0abDYAAAAASUVORK5CYII=","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAAAa0lEQVR42u3YwREAERBFQSUSR0ELYXP8zgKgbOmOQD3GYUoBAAAAAAAAAHhOkpFVv/Gc1VUJKKCAAiKggAIKiIACCsiWxUDLeZ8XaIQF5Mf/poWqEUZAAQUUEAEFFFBABBQQAAAAAAAAAA6beZ+b8bqWNnEAAAAASUVORK5CYII="],"podcast":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAADpUlEQVR42u3dW0hTcRwH8O85m9tcSzeaumYXs3IoOlHK7IYalQ/mYwRRhE9FGdFrPVVQb71kIkH0VEYv0Q0iB12ge7G5CNMuiilHzVCXrm3u0oMvyaZuO+I2/X4fD+eM7bPf7//fOfvvTECcGX/QGMIiiq6+SYjnOGEpo80HpkA4eZAi8eS9dpF48hBF4slDFIknD1EknjxEkXjyEEXiyUMUySEvIqtPXhWyAuejApn4I7B9WYEEJCABGQISkIAETIbcft6DnsHxlAFUJtsTOn+rHT5/EHk5OtRYTaiy5mBLgRFpyuRslqQ7Eyk6eg8+f3DaNq1aie1FWaixmlBtNSFbr2EFxhK31482u4Q2uwQAKFyTiRqrCTVWE0rzDRAFgYCxpKN3DB29Y2h+2Am9ToWq4hxUW03YWZwN/TIVZ+F0tQLqNEVU+46O+3DvzU+cvvYex668YQUCQEmeAddPbcOLz4Ow2SU8dQ5gdNw353GhEFt4WhXWlptRW25GIBjCx6+/0eaQYLNL+PlrgpNILFGIAiosRlRYjDh7oARd/S7Y7BJsDgmfekYSUnkpPYkU5GagIDcDx/dZMDTqgc0h4UKrk2ci8SRbr8HB6nXQRDnpEJDnwgRkCEhAAhKQISABCUhAApKAgAQkIAETE+9kAC73ZEoDLvgV6UAwhNZn3bj7uhfO7qnL8cYMNeorV+NEnYWAc+E1XH6JVx2/pm0fdnlx48k3PHrXh0AwRMCZ8vhDfxje/xka9QCY+hKJY2CEdPa7otovd4WWFRgpBl10yy72lptnHAK6+lxw9ozA7fHDbNRiW2EWlqenLQ3AuopVaLr/BWOzzLz7d6zFrlJT2PanzgGcu9mOvmH3tO3pagUa9mxI2Ni5oC2cnanBnTNV2F22MmztyyqjFhePlOFSQ3nYcd+lPzhx9W0YHgD89QbQ/LATbq9/aXyMWb9yOVoaKxEIhvDb5YXHF0CmToVM7cxt+Mw5ELZmMFISsQgzYSsTFKIQ9UJJz2Qw6jeHp3IRsmnjijn3USlFHN6VT8BI2WIx4tAsOMYMNVpOVmKDeeErMKV+rdn+YwQ2h4S+4Ql4fAGkq5TYWpSFus250KoTMxql1Oqs0nwDSvMNvBqzmEJAAhIwtQHjvXMjM3V/QVYgWzgJANnG8bUvK3A+W5hVGHv1hVUgEWPDi9jCRIweb8YxkIjRm4ixHkC8GD4HEnFuA1HuAyxlPIB/RiC7aOKuLv4dxlT+ASElSEx+rlWjAAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAACAUlEQVR42u3aMWtTURyG8fefirbgICiI3To4KDoWRwURxIIU2o9QRPAjuHaui4NLl44udREULAh2UHHoVihY6NDSoaaKoU2l7ePgKYRyc3OvQ27SvD/IkpybhCfn3ITcI5mZmZmZmZmZmZmZmZnZgAGeANdd4v8DNvlnDXgBPADOu0z5gK1+A4vADDDaS+83ejGgpAsdhq1IeptuXyLi2AHLBWz1Q9K7FPN9RNS9hKEB7FPep26/31qPdvwm6YqkKUkLaZb15YqqagZ+PHXfEHAXmAO+58zAZQfMCJgx5hbwHPgKHDtgyYCnxo8CT4GDKgLW+j14RGxFxCtJ+1W8fk3mgA7ogA5oDuiADuiA5oAO6IAOaA7ogA5YBDAMXHLActGGgGfAZ0l7knaB7XS947LndOd4H3IuCm0Ch2X+0m957p9V/KV/rsuvNy3pfs7jJ9s2jryEs90uOG6jXwJ2ewbuFBy32O4UkD6EcUkXU+iliPg1KOfAa0C9w/aM+TbHTgDrGeMbwGzawbU8CBFvAG8y9r6sAzM5xzQL7I05818iiohVSZNpOV6VNCKpHhG7OYc9UrEdW3/OfMCWkEeStgoOHyk4btU/FrOX8L0Cy7cJ3HSt9hFf5sTbBh5WspL6LOIdSY8ljaVlvSdpSdLriGh4mpmZmZmZmZmZmZmZWRt/AWM6SCkSdMZlAAAAAElFTkSuQmCC"],"reading":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAACbklEQVR42u3dP2gTYRjH8edeSy2xKqStqbWljir+C41KN3FUBwUHBwUXJ8FBcFGkU0GHQhdBcBKkiHQSRRCxdFRa+h8EBbGmaUhsFGxNa2LOoTip2Lv38t7lzfe35+D58HveOw6SOOIzlycmXLEo95NJx8/nnHpGCwLTAU4PUoGnN7sCTw9RgaeHqMDTQ1Tg6SEq8PQQFXh6iAoOvSjap9dCGhhEA4n/OKwvDQQQQAAJgAACCCABEEAA6ywN1brw+8fDslYoRGLI7lMnpbmrs7YA0y9fybeP85EAbEv1VA2QFY5qA3+nNXlIem/3Gx8sNzYur2/2cRPhLswK68X9WZFycdX4YJUfJTsAl6Zn5PmZc6wwCamBsURCdp04bnyw79msLIyMWgDY0S57Ll0M5THGBCArDKDlZ2Axm5N3Q4+MD7a8kLEDcGVxUd4+eMgKk5Aa2HJgv6Ru3TA+2OepKRnvv1P7gE7DJmncvs18M2IxVpgzkDMwgJcJk9Py7PRZ85O5rh2AruuKWyrRQL9pam2RxLGjxgcr5vOSezNW+4DNXZ1y8OqVUF4mmADkJgKg5Wfgan5JPjx5av5lwvwnOwCX02mZvXuPFSYhNTC+b68cvn7N+GCF2TmZHBisfUC1uVG2dOw0DriSybDCnIGcgQGcRTNz8uL8BeODVUplOwAr5bKsfflKA71mx5GUbN3dHYkhm+Lxql2b7wtzEwEQwLoG9PvLjWT99wVpICscAUDW2N/60sAgV5gWem/fHw0E0RveX1cYxI3j/fMMBHHjJsrrB8Dz8BwI4v8NlO4F6hlPhD8j0C6N73bxdxjr+QXSDNW0mWrkVAAAAABJRU5ErkJggg==","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAABTklEQVR42u3YvS4EYRTG8eewWQq9SEjER0RcgwTVrlalcgN6jc4laFQ6hV5CQaNwBVMoFBqhUFGQKB6FQqWw2dkz8+b/u4B585w558zklQAAAAAAAAAAAAAAAOoSdT3Y9oGkmYbkPImI+7YVsJK01pAC9iPiqo4HjzGEzS/gTSSQ1C+lgHQg/tYZwRnjtqcSsk2WUsANSe+MMNI68FHSWUK2BUm7rX0ztiv/uE46v+dfPUaYHcgOHNS87cOEbMulFHBR0hEjjLQOvJW0k5BtS9J5CQX8iojXhN+YN0aYHcgOHIZN25+lNkdnREEm6MDBPUm6SMg2J2mbywQuE/gKI3kHztreT8i2WkoBVyQdM8JI68A7SXsJ2dYlnZZQwI+IeEj4jVlihNmB7MCh7CLbLwnZuqUUsCtpmg78v0tJVUNyPrNsAAAAAAAAAADt9g1sVGrK8xnvXAAAAABJRU5ErkJggg=="],"email":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAAFEElEQVR42u3de1CUVRjH8e/7LqwQqIBG3hdQ85KiEGpeEEQds0zLvEwZXoosmykbx8qYTMxrNcOYTdKMNxxMR8dksBonabgISbZoKqOjIBfBEANFtpUFcXf7g8nESwgviCzP7++zZ+f97POc8+7ZnV2FRibqx/N2HChRU/oojXmc0pbRmgJTEThtkKrgabt2VfC0IaqCpw1RFTxtiKrgaUNUBU8boip42hBV4dAWVapPWxVKBTZFBUoaH0XaVypQAAVQACUCKIACKIASARRAARRASUPi1JyT22xW0nduaNEL7N4/gN7Dw1onoN1q5UzKgZZtMVXXegHrRFHoOWgYznrXZn+qssIcTKXFrb+F65ajnYqSi4x742O6PunfLE9hvVmDMX4r+cfTHHATURRMpcUc+HwxGXs2Yb1Z0+RV9/3KNzlxcDd2uw0UxbEAwyIi6dJ3MHa7jZM/72FfVASlBeeaZKM69sMO9q96m6t/5qNzcmbEjIX4BoxxLMCO3j2YtmwjI2e/g85ZT3lxAfGrF5GZsB2bzdqoOcsvXSB+9SKM8duwWW/yuE8/Xl6xmYDn5qAoD+fSHt4aCCiKypBJszH4jyRp6zr+yjtDZkIsF05mEBYRiWc3n/+WTJuNssIcqivNeHYz4ObR+bbl1EbWoX0c3b8Za80NVJ0TgVPCCXwhHFXVOc594P3i0bUXL0V+w4mDuzAmxFJacI59UREMnx6B/6RZFGX9zuG4aMxXLt9aP3sHhTB27lJuWMwkbVnLpexTAHj18CMsIpLOvfo63o30/1ajqhLw/GsYhowiactaygpzyNgbQ3ZGIlcv5tVuBLft4LnGFMqKcqksL6Om2oKiqgx99hWGvbgA1cm57b6V8+rhx/Tl3xI0bT6qquNK0fm6eLeloqSImmoLHl1qK3jEjIUtivfIvBdWdU4ETVvApPfW1DvW27c/M1duxdtvoBwm3Bm3jp3qHePS3gOds15OY+6MxVROZkJsveMuZZ/ibNpPbeM05kGTa0wmLS6aKrOp3rE1VZWkbP+CvMxUQuZ/iJtn57ZbgVXmChJjVpAYE0WV2YS7lzeT31+PYeiou19pvQsT3vqUQROmg6JQmHWUvcvnkX3kUNuswPxjhzkcF43FVA5Av9GTGf3qu+hd3TD4jyT/eBr5x9O4YbmOV3cfBoZMxb3TE/QZMR7fgGBStq3n7yuXSdqyhrxjqYTMW4prB0/HB6y+biL9u6/I+e0XAFw7eBIy/wN8ho6uM843MBjfwOB7ztF9QCAzP9vOkd1fczb9IAV/pFOSc4rg8CX0HjbOcQEvnDhC6o4vqay4CoBfUChj5y7Bxb1jg+fSu7oR+voyfJ8eS2ps7ZyJMVHkZaYQHL7E8QAz9m6iJCcLgHZu7RkzZzF9n5moeV7DkFHMWrWDtLhoco3J5BpTKD53Ev1j7o4F+C9ez8HDCV3wUZ3DAa1xce/AxEVR+AYGk7ZzAxZT+a211XFaWFF4KnQqA0KmYjFdw2K61gyHFAbGL/yEX3dtpOLyRQcDtNs5nZzA6eQEHCnyubDWxmruL5lXV5pb9AJ1Ts446du13hZu95B2Q2lhARRAiQAKoAAKoEQABVAABVAigALYOgAb+8uNktrfF5QKlBZ+BACljRvXvlKBTdnCUoUNr767KlAQG4Z3zxYWxAfHu+8aKIgPbqI29AGC14D7QEGs30DVOkFbxgP5MwLNRdPo6pK/w6jNPwAn3XUdon4ZAAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAACjElEQVR42u3YT4iNURzG8edcw9iYMNMoSlEKUSaKzWxkQ2PCQmKsLGSLBQvNbCRlI7OQRBYWM5QpRVaKDY0kTI2FIosx+bMR89/X5qgzb6O5ZubeufPO86nbvfc9557f+z7ve89775HMzMzMzMzMzMzMzMzMzMzMrEKFUg4OVElqn+VjfBxC6CjV4FUl3vkqScdnOcBRSXM2wHEXpKRHkn6WoVaDpLVzfn4AFjPee6CxhPWqgYvAWFKzPS8B/o7PY8AloHqGazUAbyaol5sAW4CnyfseYOtM3KiAc8BwHHcQOAPcy1uAO4ACcAoYiNtGgLZ4t57K+BuA7qTGC2BTbLubuwCT7euBZ5kD35j57AJgG7ALWJlpKwAnkxMxDLSmJyLXASYBnQWGkq/e6RjOHuBjZj7rBJYBa4AnSdtroGGC2vkOMOmzGXiZ9HuVuYum3gE/4utR4AKw6B/jzo8AY7+FcS4coTi9wPZJapclwEJF/J8MYSSE0CZpXxHduyVtCSE8r4R9L1TYRdtXRJ8vIYTBStnhQgV93VdIai2iayNwzAGOD++gpB5JzUV0XyLpOvAAWDWvAwTqgM64WlIr6ZOkJkn3J+j+S9JhSVfiwsRuSW+Bo8qrSX4HHgD6k/abQE3Svh+4BXQB54HVSdtO4EPy2a44BeT/ZwywHLidbP8MNE9h7BrgRjLO1zgV5DdAYC/Ql2y7A9RNs0ZTZszOODXkLsB0JeY7cGQG69QCHcn4/fFfS64C/OthdnFgBusdAr5l6pU0wHIv6V+VdE1SPVBfghq9klokXZa0rhwHVc4Ag6QT8ZEbBdm0r4pSz4NLZ/kYh0IIAz7VZmZmZmZmZmZmZmZmZmZmZmb/5w8H09xavg6rGQAAAABJRU5ErkJggg=="],"brief":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAAFSElEQVR42u2de1BUZRiHnz27sEvsLveARG3MNRLU1JAyaqZQptHGjJrMJitTE52yUXOU8RJCOU6Z1xnQmZwRdWympkhqLFG8BF7CwFuA18ILkCDKTdiFvfTHBlPBKnuRheX7/bnfe97d88zvPe933pk9R4aDun5kiQUPUsTTq2WOHCfry9BcAVMmwDkHUhLwnDt3ScBzDqIk4DkHURLwnIMoCXjOQZQEPOcgSgKecxAlgcM5ScJ9zrlQONAVDhRyXDJRvsKBAqAAKAAKCYACoAAoAPYkXa2oZ9OOIvYc+kMAdERXKurJ/K6YnPwyAVCUsFDPAXjmXPV9yVtV08TStXnoDUbPBbgru5R3k39m+/fFLs1783YzSctz2JtXxtZvznouwLAQXySZjI2ZRezcXeKSnLfq9MxZsY+rlQ0Mjwxh+qvDPBfg808NIHlOLADrtxWyK7vUqXx1DQbmfryPP6/XEaULZtPyeB5QKboVoHzBjLiU7vzCxx4JQqNWcuxkBcdOVaBRKxk2JLhDnMloxmSBUVGhDB0c1GG9vrGFuSn7uVh2m8hBgaSvHIfa17vbm4jbBqo7d5ewflshAItmxjBlYmSHGL3BiFwu4aWQOnz+3rIcSi7VoHs4gM2p4/HTKN3ShRW4SW++NBSzxcLGzCJ+OHCZV14YgkIuUVZex/asEo4UllNT2wxARJiG+LEDeGtyFH4aJSqlgughwegNRtJXjnMbPLc6sE3ZuZd4NqY//lol3+69wJovT9BqNHcaG+inYt3S54jSBWOxQGNTCxo3lG2PAtimr348xxdbT9wzTqtWsmPNBPqFqsWdSJsult1m/bbfuhRb32jg04zj4lbu38rMKsZk6nohFJyu5FRplQDYpqNFFQ4cU94jAN63Llx+o5HpS36yuR47PJy0+XE0NbdS32hwKD/AqozjHCq4ZjNu8awxxI8d2PsAthpN3KrV21yvbbBC8/aWI5OBxc5WdqeptT3P3b6nSW/snQ4cEK4lK32yzXVfHy/rD5BLBPip7gqhM4UG+wKQnBTLB9NG2YwLCfTpnQAlSUb/cE2XYuNG9yM797Jd+WNHhAMQoFURoFX17SYyZUIkcrnMDndreHZMhOjCbXp0UCBz3ni8S7EqpYK0+XEo5JIACGA2W7vH2y9HM/O14XeNDfRXsWlFPFG6YM6cr6ZZb+zbAHPyy5i2aA91DQZkMkiaOoItaQk880QE3l7y9riwEF9enxjJ1xsmMXLogxQV3yBp+T4+/OSA2yG6bRqz/+gVlq3Lx2y2cLjgGpPiBwMwOjqU0dGhWCxwq64ZL4WEVv3faUtYsC8BfiqKim8wLy2XDW4YpLrVgQePX2Xp2jzMZguzp45oh/f/faShxYS5k8HMQ6FqtqSNJyTQh5MlVcxLzXWbE7sd4C8F10lek4fJZOGdxGhm2bju/Xq6kkmzs0jZeKTT9YgwDZtTEwjy9+FUaRULVh2kpdXk2QDzC8tZ/PlhjCYzU1+M5P1pI53KN7CflozU8QRoVZw4+xcfrT5sc5bY6wHW1Daz+DPrCSYm6Fg4I8YleQf19yPjn5H+7xduUll9xzObSJC/DwtnxHD2fDXJSU+6NPfggf6kp4xr32R7bBdOTNCRmKC7b5vxPnsn0pslAHoqQLlkHS5IclmPBij+qSRKWAAUAAVAIQFQABQABUAhAdANAB19cqOQ9fmCwoGihHsAQFHGjpWvcKArS1i40H73dXCggGgfvE5LWEDsOjyb10ABsetMJHsPEPDs2AcKiPdmIDmboC/DA/EyAqdN47C7xOswrPobzi7pn0OJN0UAAAAASUVORK5CYII=","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAACoUlEQVR42u3aS2xMURzH8f/xKKl3p6jEQiseISQ2kgphIyGESCOxYNNEMpJKNU0TKwsLLIlNu2DHyo7YYIGQiJAgLMqGBFNhJerZfC38J3PL3HmZkbr399nMZM7/3jv3N2fuPefMmImIiIiIiIiIiIiIiIhISgHLgVPAAaVRW4A7+eXKRH6fk/RRKcB0BQhsaNB+FwMXgeYkX9f6/Lo2UM9rILAIGPb6E0kOsAsY8xPtr0eAwALgmdfeAWYm/e56kIK+vwkQyACPve4eMDstQ5TeSIi9MTWrgUEgG9M+D3jo+3gAzE3bOK8/EuLhmJpmoCnm9fu+7SMgk9bB8kCkB03111YC54C3kYBf+KwkE9n2LPAUmJ/2GUc30OrPs8BX4o0A6702pO5rW8V1sZQPQIcSGx/eWuA7lbum1MYHeIHqbdRcuGBbDdtsnwhvfEoDe1WHmd0tUXI9hLAfmGVmLTUcot2PM2Rmu0vU9YQQLv13AZpZk5ktLNHe6o9fzAwzC1XuPz/ryJQ5TkOndqGBPXByvpfE+BhCGPHaXJkQihkMIRzyceCcEnVvQgijSb+JnK/hJtKl228hwHVVDmOG8zMXKYR4tMLwPuVnI1K4VuanZsfLhJcDNnl9JzAj7eHt8yWp6CLBFuAy8DkS3EvgTGTOvNnbb6Y2RGAv8MMD6i7SHoA2oKVIWzvwyre9lfhV6CIB7IncNI7F1EwDluR7XZH2pcBr38ft1PREYBfwzU/8ZIm6Spb0V0TWDW8A05Me3o7Iet/pMrWV/qi0CnjntVeLrWAnJbw2YNRPdKiC+mp+1lwDvPe1wmWJWEz4Y84YQg44YmadZpat876fAFv9+XMNDk1/LkoNBZjgAMd+exQREREREREREREREREREfnnfgL48fnd/DZPIgAAAABJRU5ErkJggg=="],"assistant":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAAD3UlEQVR42u3dW0hTcRwH8O8528xygpQ1La3UbJbmrV7KJdEVzaIIxBpdqJ4CiYLqISIoeogeIogwuof5lElE9FCmZRqpg/KSt9a6zyxrK5ea6XoIBPG2nb/mUb/fp+2c8z/nvw+///7nnMGOBIW5kfPLjTEU85ZJkpJ20nhGGwpMiXBikDLxxD67TDwxRJl4Yogy8cQQZeKJIcrEE0OUiSeGKJNDLDKrT6wKWYFDUYGM8kgcvqxAAhKQgAwBCUhAAqoxra0/CCgSh8NOQJE01D8loNL8/PEF1lfPCKg0VmspbK8tcLvdBFSSyor7cLm+w2azENDr2feXE9VV+QCAsme5BPQ2T4qy0dHRBgCwlN+G0/mZgN5MHoUFl7rfd3Z24O6dUwT0NHm3jqOt7WePZZby26irLSLgYCkpzsGL5/f6XJeTfUB1Q1lVgC+rC5CXe6zf9S0tzbiQtatXdRIQQFXlfVy7momurs4Bt7Pb63D+3A64XA4CAoDb7Ubhw4u4diUTfzraPWrz7l0Fzp5JR2Njw4gDjuivct+aPyD35lHU1jxW1N7HZyJSUvfBlLwNsqwZP4BO52c8KriMkuKc7nM9kRgMEVi5eg/iE9b+d8j/AtjV1YmmptewvipFdVU+GupLBv2uUxK9fjLi4lMx15iE2WEJ0OunDDugdjh33t7ugsPRiDc2Cz5+qIHVWopGe/2wHa+l5RvKSnPx9etbfPpYg5mzYhEcbITePxAajXb0AU6Y4AeDIQIGQ0T3subm9ygvy0NxUTZcru9Ddqyw8EVIMpkRs2AldDrfsT+J/P7disKCS8h/kOXx7NtXgoIisXHTEcyJXDz+ZmEAaGqy4fqVTNjtdd51XJKwbPlupKTuH7bhOSrOA6dNC8Pe/TcRHb3c4zYajQ5bt59B2rqDI4qnmisRnc4XO3adQ0Jimgd4WuzcnYW4+BReifToiKzBZvMpGKNMA26XseUkouYl81q4v+oybz2NgIDgPtcvTd6GxIXreTdmoPj5BSA940Sv5YFTZyNt/SG1dVedN1SNUUsRHbOix7INGw9Dq/UhoKdZtXpP9+uQ0BjMm79Mlf1ULWDozFiEhEQDAJJMZrV2U92/CyckpkGj0SI2bg0BlSRy7hKEhMbA19efgEoyfUYUwsIXqbmL6gaUJBlGo4mAIgkKiiSgSPT+Uwgoeo1MwDEcAhKQgAQkIENAAo5WQKX/3Mj8+39BViCHsAoAOYyVDV9W4FAOYVah99XXqwKJ6B1en0OYiJ7j9fsdSETPTWRvGxDPi/NAIg5uIIvuYDzjAXwYgXDRKK4uPg7jX/4CrVRf8jELrrQAAAAASUVORK5CYII=","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAAB4ElEQVR42u3aPWsUURxG8WfMBokgKmnEaKFNCi20sBJRfCEiIjaikM7OUkir2FpY+AGsBJF02kiwVFgULXxBxNIuprGJEiMeiwyY6O5mZ9aEjXt+n+DOYe6dP5dJJEmSJEmSJEmSJA04YHs/r2/TBmi4x4C9OWnA+tt3Z5LjHmT1A14C5oDCGvUCPmDJUWtUj7cD+FoGvGuR6gGv89sCMGaVCh8P4Asr3bNM9wGnaW3COqvHu0p7s27lzvHOAYt09gbYZq2/410AvtGd58Co1ZbCFcAU8INqPgD7Bz3eXuAx9c0D14ChQQs3BtxeNij36j0wCTTW+1mKdQrWSDKe5FiS80lOJVmLt2YuyXSSJ0maRVF83tABga1Jdic5kuRgGfDAGj/TfJJnSZpJXiR5m2S2KIrF/2X77gNulrcs/9JT4DIwMijn4BbgRoXRpZ13wIlB/hKPl8NxVT+BW8CwsyCMAI8qxFsALjpFr4w4BNzvIt534IzFWkccBmZWCThpqc4RR4FPbeLdsVB3ESdaxPsIbLZO9xEf/hHwrFWqBTy8LN5Li9SL+KoMeMUa9QJOlWOLN9A1Ax4Cmv28xn7/ueh1ebOiHt7C01boLeAuK/QWsGEFSZIkSZIkSZIkSartFxG+17tviZDrAAAAAElFTkSuQmCC"],"schedule":["data:image/png;base64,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","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAADcUlEQVR42u2aTWhUVxTH/3dMNQFbNbQVBnEhtJqNNdqPUIMLQUUKoRCkEkGUgjR0KaKbQAShewuhLdJVoYV2IYJBF9oiajddpG1oi3TT+hVT41epxkz05yIncHlmkozTN+N7c36bd9/MPffc+59z37xz75Ucx3Ecx3Ecx3Ecx3Ecx3Ecx3Ecx3Ecx3HSIjxvHQJaJbVLKkpaJqkg6Y6kG5KGQgjX/Wd7WrS1wCfAJebmCvAp8K4LB+8Agzw7F4FtjSjcYmAAeJwQZAg4DGwGuqLPe4FO4BBwfgYhvwVeaRTxXgf+TAhwHHg7Ua8j+n5n4rs1wJfAZFTnBtCRd/E6gJvRoP8AOmepO6OAUZ024EJU7z7QlefIG4sG+znQPIfYswpo9QpAX/Q4eABszJt4Lyam7YF5RuucAkb1dwAlq38TWJEnAT+LxOivYLrPW0Cz2RXZDObpuTc9vU5WaFeRgGZ3NLL7IA8CnrbB/AsUayBgM/C32f0GFNIcXyFl8dZJ2mq3AyGEa6nnpiGMS5p+TLRJ6sqsgJJ6prWUdLSGgf+15c+StCvLAnbb9ccQwtWarZCE8EDSCbt9D2jJnICWWq2y2+/r8Pj9wa4tkt7IYgSuj8q/1EHA4ajcnpaTphQHEL/IXq6yrdXlUr5ZaC3Tl8wIuDQq36uyrf7on7XavmRmCsdtU+fX0aYsRuDdqPzSM9hfkrSjCv9LJB2z8u0sCjgalYuVGocQbkn6roq3gPVl+pKZKTwUldfWYdq2lelLpvLgUctJz9bB9xfm+xGwNKsCHrNBTAIv19DvC7bED3Amy6ncN3ZdIKm3hr/d+5JeTfQhkxEYgJ8tEsaAZTXw2QT8bj5H0syDayVid7Su91UN/PVF/vYrD0SLqgAfpehna7TV+SuwMC8CrgTuRv+KPSn42AT8Zz4mgA3KE8AWGxi2R9IHhP+p7T3AeBTle5RHbNesFA30HPBaFe0tt2MdMQeVZ4DttsE0zUM7J7OigjZagSPAvaidCWCvGgE7pZA8JDQJnAI+tCMbIWGzCuixiBtP2A4Db6mRsCMZ+4C/yhxdK1kqOGJROhP/AAeBRWpUgIXAbou+0jzOBD626P0YWFzv/ofnTMwlkt7U1H5KUVMryQVNrS2O2KrKTyGEUTmO4ziO4ziO4ziO4ziO4zhOQ/EEYj6PcefS9nYAAAAASUVORK5CYII="],"general":["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAAD50lEQVR42u3d3UtTYRwH8O95TstN0spZOUuXZWFNzV4JYtO8CNIyykgwyouIbvpzuoluMih6s6A3I6KWFkSvpo1quqHmS5kTHOnZ3M6eLkSIXtDt7Jyds/2+92fnOR+/z447/NgEJJhLl9o40ignTzYKiRwnZDJaMjAFglMGyQhP2bUzwlOGyAhPGSIjPGWIjPCUITLCU4bICE8ZIiMOZWHUPmUtpAYmo4GUxCPQ9qUGEiABEiCFAAmQAAmQQoAESIAESIkni/SykKmpKXg83fg6MIDhkSEEJychSdPgnMNssSBnSQ5shatRVGSHo7wCy5Yt18W6U/40xu/rg/vpY3i9nxGLxRa2aEGA3V4CV00tHI4KCIKQeQ0cG/uO223X4fP1xn0s5xz9/X70X/TDZivEkcYm2NeWZE4DO549wcP2+4hGI8m5CEGA07UXdfUNYIylbwNlWUbbzWt48/plUl+Xc46OZ0/wbXQEJ1pOISsrK/3uwpxzXLncmnS83+P1fsaF8+cQiUTSD/Dendvo6e5S/TyDgwO4crkVnPP0Afz0yYPOTrdmrfB87MaLFx3pARgKSWi7cVXzu2P7/buYCASMD9jZ4UYwOKk5YCQyg0ePHhgbMBQK4bmGW/fPdL1/i/HxH8YF7P7wHpIkpQwwFovh9auXxgX80PUu5Z9V1V6DaoCyLMPv70s54MREAIHAuPEAR0dHIMuyLp6YDA99NR7gj7Hv0EvGVFyLaoCSNK0bQGl62niA4XBYN4DhmbDxALV8IjLvWhZnGQ/QYsnWDaAlO9t4gCtWrtINoJprUQ3QZiuEKIq6AFyzpsh4gKIoYt260pTj5eVZYbXmG/Oj3JaqbSkHVHsNqgJWbqmC2WxJGR5jDDt37TYuoNlsgdNVkzLAqq3bkZ+/wriAAOB01SA3d6nmeCbTYuzbV6d+y9U+gdlsQePRJs0B99cfRJ7VanxAANi0uRxOp3Zb2VFeiT17XNq8z2p1UQcaDqOiskr18xQX29F8vEWzeRnNAAVBQPPxFuzYqd5dcePGMpw+cxYmk0mztms62iGKIo41NaOgoAAP2+8hGo0m7Y/jdNWgrv5Qes/GzMVVXYuyMgdu3boGv0/ZY/+MnM76Pb6+Xrjdj9Hr/RLXfGCxfS2qq2vhKK/MzPnAuawv3YD1pRsw9fMnPJ4eDA70Y3h4CMHgJCRJAuex2QnVnFwU0oRq+oWGzAmQAI0NmOg3N1Jmv1+QGkhbWAeAtI0T277UwGRuYWph/O37q4GEGB/eP7cwIS4c77/vgYS4cBMW7wGEF8f/gYQ4vwFT+gKZjAfQjxEoLk3C7aKfw5jNL5BPbGeYZVZ2AAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAYAAACOEfKtAAACBUlEQVR42u3aMWtTURjG8f8btaBU04BdnB2aoYMuios4O0g72N3FrSCduvkBLPoJXEUQ1EVxUkRBLB1KQQpSRV3sVIulSrV9HFJQnJTk3HvOzfP7Arn559zck5MXzMzMzMzMzMzMzMzMzMzMzCxTkcuFSDoOXALOAKeAE0AHaAFfgHVgGVgEHkTEJ398vXDnJT2S9EP/bk/SC0lTkmJYw01Ieqr+LUs6N2zx5iR90+DsSroh6WDTwx2SdFvpPJF0tKnxWpLuKb1Xkg43MeBNVed+ox4uki6qerON2AdKagNv9vd1VdoGJiPiXcoXaVXwRq7VEA/gCHC96BUo6RjwARir6dtjF+hGxNtSV+DlGuMBHACulHwLz2TwDJsp8haWNAJ8BUYyiHgyItZKW4GTmcQDOF3iLTyR0Va0W2LATkYBOyUGHM0o4GiJAbcyCrhVYsCNjAJulBhwNaOAqyUGXAF2Mgm4VFzAiNgBnmcQ732qTXQVP+XuZhAw6TWkPo1p0zuNadcUr+zTmIjYBG7VuPrupIyXfAX+sQp9It3nKrxaw+qbTx2vUv5Xrv+A/l94ABE9mTCgkHOSvg94Nmah8bMxf0XsSnrm6az+Q16Q9FjSz/+cD3wpabruh0VOE6rj9CZUz/J7QnVsf6u1CXymN6H6GngYER8xMzMzMzMzMzMzMxsavwDFqxPAzSW9zAAAAABJRU5ErkJggg=="]};
function notificationArt(payload) {
  const kind=typeof payload.kind==='string'?payload.kind:'', route=typeof payload.deeplink==='string'?payload.deeplink:'';
  const key=kind==='ledger_nudge'?(payload.ledger_direction==='in'?'receivable':'payable')
    :kind==='habit_nudge'?'habit':route.startsWith('/calendar')?'calendar'
    :kind==='medication'||kind.startsWith('health')||route.startsWith('/health')?'health'
    :kind==='podcast'?'podcast':kind==='reading'?'reading'
    :kind==='pulse:email'||kind==='email_alert'?'email'
    :kind.startsWith('brief')||['pulse:morning','pulse:evening','pulse:weekly'].includes(kind)?'brief'
    :kind.startsWith('pulse:')||kind==='schedule_result'?'assistant'
    :['reminder','schedule'].includes(kind)?'schedule':'general';
  return NOTIFICATION_ART[key];
}

self.addEventListener('push', (event) => {
  /* A push with no body still deserves to arrive — some push services send a
   * bare wake-up. Fall back to something truthful rather than dropping it. */
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const kind = payload.kind || null;
  const title = payload.title || 'MyPro';
  const body = payload.body || '';
  const actions = kind==='ledger_nudge'&&payload.ledger_snooze_token
    ? [{action:'open',title:'View IOU'},{action:'ledger_snooze',title:'Snooze 10 min'}]
    : KIND_ACTIONS[kind] || [];
  const art=notificationArt(payload);
  const options={

      body,
      icon: art[0],
      badge: art[1],
      /* An optional artwork/cover enriches the expanded notification. */
      image: payload.image || undefined,
      /* Group by kind when there's no explicit id, so a second reading
       * reminder replaces the first rather than stacking; distinct ids stay
       * distinct. `renotify` lets an updated one re-alert. */
      tag: payload.id ? `mypro-${payload.id}` : kind ? `mypro-${kind}` : 'mypro',
      renotify: false,
      timestamp: payload.timestamp || Date.now(),
      actions,
      data: {
        deeplink: payload.deeplink || '/',
        /* Where "Resume" should land (falls back to the plain deeplink). */
        resumeDeeplink: payload.resumeDeeplink || payload.deeplink || '/',
        id: payload.id || null,
        kind, habit_id: payload.habit_id, date: payload.date, action_token:payload.action_token, action_url:payload.action_url,
        ledger_snooze_token:payload.ledger_snooze_token,ledger_snooze_url:payload.ledger_snooze_url,
      },
    };
  event.waitUntil(
    self.registration.showNotification(title,options).catch(()=>{
      // Keep the same ID/actions and retry without artwork if the platform rejects it.
      return self.registration.showNotification(title,{...options,icon:'/mypro-logo-light.png',badge:'/notification-badge.png',image:undefined});
    }).then(async()=>{
      if(payload.receipt_token&&payload.receipt_url){
        try{await fetch(payload.receipt_url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:payload.receipt_token})});}catch{}
      }
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  /* "Resume" uses the resume target; the body tap and "Open MyPro" use the
   * plain deeplink. */
  const ledgerAction = data.kind==='ledger_nudge' && ['done','snooze'].includes(event.action) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.id || '');
  const habitAction = data.kind==='habit_nudge' && ['done','snooze'].includes(event.action) && /^[0-9a-f-]{36}$/i.test(data.habit_id || '') && /^\d{4}-\d{2}-\d{2}$/.test(data.date || '');
  const deeplink = habitAction ? `/habits?${event.action}=${data.habit_id}&date=${data.date}` : ledgerAction ? `/ledger?job=${data.id}&action=${event.action}` :
    event.action === 'resume' ? data.resumeDeeplink || data.deeplink || '/' : data.deeplink || '/';

  event.waitUntil(
    (async () => {
      if(event.action==='ledger_snooze'&&data.kind==='ledger_nudge'&&data.ledger_snooze_token&&data.ledger_snooze_url){
        try {
          const endpoint=new URL(data.ledger_snooze_url);
          if(endpoint.protocol!=='https:'||endpoint.pathname!=='/api/v1/internal/habit-action/ledger-snooze')throw Error('Invalid action endpoint');
          const response=await fetch(endpoint.href,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:data.ledger_snooze_token})});
          if(response.ok)return;
        }catch{}
        await self.registration.showNotification('Could not snooze payment reminder',{body:'Open Ledger and try again.',icon:'/mypro-logo-light.png',badge:'/notification-badge.png',data:{deeplink:'/ledger'}});
        return;
      }
      if(habitAction && data.action_token && data.action_url) {
        try {
          const response=await fetch(data.action_url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:data.action_token,action:event.action})});
          if(response.ok)return;
        }catch {}
        await self.registration.showNotification('MyPro · Action not saved',{body:'Open MyPro and try again when connected.',icon:'/mypro-logo-light.png',badge:'/notification-badge.png',data:{deeplink:data.deeplink}});
        return;
      }
      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      /* Prefer focusing a tab that is already open — opening a second copy of
       * a single-page app loses whatever the user was in the middle of. */
      for (const client of clientList) {
        if (new URL(client.url).origin === self.location.origin) {
          await client.focus();
          /* The app listens for this and routes without a reload. */
          client.postMessage({ type: 'mypro:navigate', deeplink, action: event.action || null });
          return;
        }
      }
      await self.clients.openWindow((ledgerAction || (deeplink.startsWith("/habits?") || deeplink.startsWith("/calendar?"))) ? `/#${deeplink.slice(1)}` : deeplink);
    })(),
  );
});
