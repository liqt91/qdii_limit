import type { APIRoute } from 'astro';
import { INDEXES, getToday, loadAllShares, loadUsdShares } from '../data/loader';

// 只列值得收录的内容页：两个指数看板 + 订阅页 + FAQ + 每个基金份额详情页。
// /、/daily、/ndx100/daily、/sp500/daily 都是 noindex 的跳转壳，绝不能进 sitemap。
// 基金代码直接从 loader 取，与 /f/[code].astro 的 getStaticPaths 同源，不会多出 404 或少收录。
export const GET: APIRoute = ({ site }) => {
  const origin = String(site!).replace(/\/$/, '');
  const lastmod = getToday();
  const codes = new Set([...loadAllShares(), ...loadUsdShares()].map((s) => s.code));
  const paths = [
    ...INDEXES.map((i) => i.path),
    '/subscribe/',
    '/faq/',
    ...[...codes].sort().map((c) => `/f/${c}/`),
  ];
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...paths.map((p) => `  <url><loc>${origin}${p}</loc><lastmod>${lastmod}</lastmod></url>`),
    '</urlset>',
    '',
  ].join('\n');
  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
