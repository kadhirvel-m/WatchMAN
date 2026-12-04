import { handlePublic } from '@/lib/server/public-bff';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

async function handler(req: Request, ctx: Ctx) {
  const { path } = await ctx.params;
  return handlePublic(req, path);
}

export { handler as GET, handler as POST };
