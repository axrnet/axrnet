export const metadata = (context: { params: { slug: string } }) => ({ title: `Blog: ${context.params.slug}` });

export async function loader(context: { params: { slug: string } }) {
  return { slug: context.params.slug };
}

export default function BlogPage({ slug }: { slug: string }) {
  return <main className="content"><h1>AXRNET Blog Article</h1><p data-testid="slug">Slug: {slug}</p><a href="/">Return home</a></main>;
}
