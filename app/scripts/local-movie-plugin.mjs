// Test hook for automated browsers: when MOVIE_PATH is set, the dev and preview servers serve
// that one file at /__movie with HTTP Range support. Open the page with ?movie=/__movie to use it.
// /__subs is the subtitle file that goes with it: SUBS_PATH, or the .srt beside the movie.
// Off unless MOVIE_PATH (or SUBS_PATH) is set; serves nothing else.
import fs from 'node:fs';

export function localMovie() {
  const file = process.env.MOVIE_PATH;
  const subs = process.env.SUBS_PATH ?? file?.replace(/\.[^./\\]*$/, '.srt');
  const handler = (req, res, next) => {
    if (req.url?.split('?')[0] === '/__subs') {
      // Always answered here, so that "none" is not the app's own page.
      let body = null;
      try {
        if (subs && subs !== file) body = fs.readFileSync(subs);
      } catch {
        // no such file
      }
      res.statusCode = body ? 200 : 204; // not 404: Chrome logs that as an error, and the checks fail on errors
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/octet-stream');
      return res.end(req.method === 'HEAD' ? undefined : (body ?? undefined));
    }
    if (!file || !req.url || !req.url.startsWith('/__movie')) return next();
    let size;
    try {
      size = fs.statSync(file).size;
    } catch {
      res.statusCode = 404;
      return res.end('MOVIE_PATH not found');
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    if (m && (start >= size || end < start)) {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${size}`);
      return res.end();
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(Math.max(0, end - start + 1)));
    if (m) {
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    if (req.method === 'HEAD' || size === 0) return res.end();
    const stream = fs.createReadStream(file, { start, end });
    // A file removed or locked mid-request must not crash the dev server.
    stream.on('error', (err) => {
      if (res.headersSent) {
        res.destroy(err);
      } else {
        res.statusCode = 500;
        res.removeHeader('Content-Length');
        res.removeHeader('Content-Range');
        res.setHeader('Content-Type', 'text/plain');
        res.end(`MOVIE_PATH read failed: ${err.code ?? err.message}`);
      }
    });
    // Client aborted (the page seeks, or the tab closes): stop reading.
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  };
  return {
    name: 'local-movie',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}
