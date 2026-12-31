export async function loader({ params }) {
  return { slug: params.slug, title: `Article: ${params.slug}` };
}
export default 'AXRNET Blog Article';
