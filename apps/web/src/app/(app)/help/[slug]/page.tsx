import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale } from 'next-intl/server';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { requireSession } from '@/lib/auth/session';
import { findArticle } from '@/features/auth-shared-help/articles';
import { ArticleView } from '@/features/auth-shared-help/article-view';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const a = findArticle((await params).slug);
  if (!a) return screenMetadata('helpArticle');
  const locale = await getLocale();
  return { title: (locale === 'ta' && a.ta ? a.ta : a.en).title };
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  await requireSession();
  const article = findArticle((await params).slug);
  if (!article) notFound();
  return <ArticleView article={article} />;
}
