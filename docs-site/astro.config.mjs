import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// FOXFORGE docs — GitHub project Pages: https://nggkhaiz.github.io/RavenHub-License-System/
export default defineConfig({
  site: 'https://nggkhaiz.github.io',
  base: '/RavenHub-License-System',
  integrations: [
    starlight({
      title: 'FOXFORGE Docs',
      description:
        'License and protect your applications: FF1 handshake, HTTP API, CLI quickstart, error codes and the server security model.',
      logo: { src: './src/assets/logo.png', alt: 'FOXFORGE' },
      favicon: '/favicon.png',
      customCss: ['./src/styles/custom.css'],
      disable404Route: true,
      head: [
        {
          tag: 'meta',
          attrs: {
            property: 'og:image',
            content: 'https://nggkhaiz.github.io/RavenHub-License-System/og.png',
          },
        },
        { tag: 'meta', attrs: { property: 'og:title', content: 'FOXFORGE Docs' } },
      ],
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/NggKhaiz/RavenHub-License-System',
        },
      ],
      editLink: {
        baseUrl:
          'https://github.com/NggKhaiz/RavenHub-License-System/edit/main/docs-site/',
      },
      sidebar: [
        {
          label: 'Start here',
          items: [
            { label: 'FOXFORGE docs', slug: 'index' },
            { label: 'Setup guide', slug: 'setup' },
            { label: 'FF1 protocol', slug: 'protocol' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'API reference', slug: 'api' },
            { label: 'Error codes', slug: 'errors' },
            { label: 'SDK & CLI', slug: 'sdk' },
            { label: 'Security model', slug: 'security' },
          ],
        },
        {
          label: 'Help',
          items: [
            { label: 'FAQ', slug: 'faq' },
            { label: 'Troubleshooting', slug: 'troubleshooting' },
            { label: 'Migration v1 → v2', slug: 'migration' },
          ],
        },
      ],
    }),
  ],
});
