import { createReadStream, statSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

// Map files (*.pmtiles) live in ../data/tiles, which is gitignored and too big to bundle.
// In dev we serve them at /tiles/*. Production serves them from Cloudflare R2 instead.
const TILES_DIR = resolve(__dirname, "../data/tiles");

function serveLocalTiles(): Plugin {
  return {
    name: "serve-local-tiles",
    configureServer(server) {
      server.middlewares.use("/tiles", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").split("?")[0]).replace(
          /^\/+/,
          "",
        );
        if (
          !name.endsWith(".pmtiles") ||
          name.includes("..") ||
          name.includes("/")
        ) {
          return next();
        }
        const file = resolve(TILES_DIR, name);
        let size: number;
        try {
          size = statSync(file).size;
        } catch {
          res.statusCode = 404;
          return res.end(
            `Missing ${name}. See PROJECT.md to generate map files.`,
          );
        }

        // PMTiles readers request byte ranges, so support the Range header.
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Content-Type", "application/octet-stream");
        const match = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
        if (!match) {
          res.setHeader("Content-Length", size);
          return createReadStream(file).pipe(res);
        }
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        if (start >= size || start > end) {
          res.statusCode = 416;
          res.setHeader("Content-Range", `bytes */${size}`);
          return res.end();
        }
        res.statusCode = 206;
        res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
        res.setHeader("Content-Length", end - start + 1);
        createReadStream(file, { start, end }).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [serveLocalTiles()],
});
