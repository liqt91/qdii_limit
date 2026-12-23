import type { APIRoute } from 'astro';

// 抓取规则。Sitemap 地址从 Astro.site 生成，不再多一处域名硬编码。
// /api/ 下是 EdgeOne 函数（订阅确认、任务调度），不是内容页，不让爬虫浪费配额。
export const GET: APIRoute = ({ site }) => {
  const origin = String(site!).replace(/\/$/, '');
  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
