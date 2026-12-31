# @axrnet/images

Secure image URL and optimization endpoint utilities for AXRNET.

```ts
import { createImageHandler, createLocalImageLoader, createSharpTransformer, imageUrl } from '@axrnet/images';

const transform = await createSharpTransformer(); // optional peer dependency: npm install sharp
const handleImage = createImageHandler({
  loadSource: createLocalImageLoader({ publicDirectory: 'public' }),
  transform,
});

const src = imageUrl('/images/cover.jpg', { width: 960, quality: 80, format: 'webp' });
```

- `imageUrl()` builds same-origin transformation URLs.
- `createLocalImageLoader()` reads raster assets from `public/` and prevents traversal and symlink escapes.
- `createImageHandler()` validates request parameters, restricts remote sources to explicit HTTPS host allow-lists, enforces input/output size limits, transforms and caches output, and supports ETags.
- `createSharpTransformer()` is an optional Sharp integration. Install `sharp` in the consuming application.

The optimizer requires an explicit source loader and transformer. It does not silently return unoptimized files as if they were transformed. SVG is intentionally rejected by the built-in source loader. Remote hosts are allow-listed; applications should implement DNS/IP egress policy in their custom remote loader and should not permit private-network destinations.
