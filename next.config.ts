import type { NextConfig } from "next";
import { BASE_PATH } from "./lib/basePath";

const nextConfig: NextConfig = {
  devIndicators: false,
  // Served at litt.design/art — see lib/basePath.ts.
  basePath: BASE_PATH,
  // The bare deployment domain still lands on the gallery.
  async redirects() {
    return [{ source: "/", destination: BASE_PATH, basePath: false, permanent: false }];
  },
  // The social card route reads artwork and fonts from disk at request time.
  outputFileTracingIncludes: {
    "/og": [
      "./public/works/**/*.{jpg,jpeg,png}",
      "./public/logo.png",
      "./node_modules/geist/dist/fonts/geist-sans/Geist-{Medium,Regular}.ttf",
    ],
  },
  // …and never the videos or web fonts it doesn't use.
  outputFileTracingExcludes: {
    "/og": [
      "./public/works/**/*.{mp4,webm,md}",
      "./node_modules/geist/dist/fonts/**/*.woff2",
    ],
  },
  images: {
    // Only the catalog and the logo are run through the optimizer.
    localPatterns: [
      // Image URLs carry the base path, so the patterns must too.
      { pathname: `${BASE_PATH}/works/**`, search: "" },
      { pathname: `${BASE_PATH}/logo.png`, search: "" },
    ],
    // Keep in sync with TILE_QUALITY / DETAIL_QUALITY in components/WorkImage.tsx.
    qualities: [62, 85],
    // Avoid jumping from 128 to 256 px for every small portrait on the rim.
    imageSizes: [48, 64, 96, 128, 160, 192, 224, 256, 320, 384, 512],
    formats: ["image/avif", "image/webp"],
    // Catalog files are replaced in place rarely; a week is a fair cache.
    minimumCacheTTL: 60 * 60 * 24 * 7,
  },
};

export default nextConfig;
