import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  allowedDevOrigins: ['http://localhost:3000'],
  // Self-contained server bundle for Docker. outputFileTracingRoot points at the
  // monorepo root so workspace deps (@repo/*) are traced into the standalone output.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../../'),
  // Crawlers that get the page metadata (title, description, canonical, robots)
  // in a blocking <head> instead of streamed into the body. Next's default list
  // (next/dist/shared/lib/router/utils/html-bots.js, copied as of 16.2) leaves
  // out Googlebot because it renders JavaScript, so Google only saw a profile's
  // noindex and canonical after rendering. Adding it puts them in the first
  // HTML response for Google too. People still get streamed metadata.
  htmlLimitedBots:
    /Googlebot|[\w-]+-Google|Google-[\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight/i,
};

export default nextConfig;
