import fs from 'node:fs/promises';
import path from 'node:path';
import type { APIRoute } from 'astro';
import { buildDirectory } from '../lib/directory.js';

export const prerender = true;

export const GET: APIRoute = async () => {
  const dataPath = path.join(process.cwd(), 'src', 'data', 'portfolios.json');
  const rawData = await fs.readFile(dataPath, 'utf8');
  const parsedData: unknown = JSON.parse(rawData);

  if (!Array.isArray(parsedData)) {
    throw new TypeError('Portfolio data must be a JSON array.');
  }

  const portfolios = buildDirectory(parsedData);

  return new Response(JSON.stringify(portfolios), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
