/** Import boundary rules from ARCHITECTURE.md 0.11. Run from the repo root. */
module.exports = {
  forbidden: [
    {
      name: 'no-cross-module',
      comment: 'A module never imports from another module. Use a port from core/ports.',
      severity: 'error',
      from: { path: '^src/modules/([^/]+)/' },
      to: { path: '^src/modules/', pathNot: '^src/modules/$1/' },
    },
    {
      name: 'only-composition-root-sees-modules',
      severity: 'error',
      from: { path: '^(src|scripts)/', pathNot: '^src/(modules/|composition-root\\.ts$)' },
      to: { path: '^src/modules/' },
    },
    {
      name: 'composition-root-uses-module-index',
      severity: 'error',
      from: { path: '^src/composition-root\\.ts$' },
      to: { path: '^src/modules/', pathNot: '^src/modules/[^/]+/index\\.ts$' },
    },
    {
      name: 'core-is-independent',
      severity: 'error',
      from: { path: '^src/core/' },
      to: { path: '^src/(modules/|composition-root\\.ts$|server\\.ts$|worker\\.ts$)' },
    },
    {
      name: 'contracts-are-independent',
      severity: 'error',
      from: { path: '^src/contracts/' },
      to: { path: '^src/(core|modules)/' },
    },
    {
      name: 'controller-not-to-repository',
      severity: 'error',
      from: { path: '^src/modules/[^/]+/[^/]+\\.(controller|routes)\\.ts$' },
      to: { path: '\\.repository\\.ts$' },
    },
    {
      name: 'services-without-express',
      comment: 'Business rules and database code never import Express.',
      severity: 'error',
      from: { path: '^src/modules/', pathNot: '\\.(controller|routes)\\.ts$|/index\\.ts$' },
      to: { path: '^node_modules/(@types/)?express(/|$)' },
    },
    {
      name: 'only-repositories-query-tables',
      severity: 'error',
      from: { path: '^src/modules/', pathNot: '\\.repository\\.ts$' },
      to: { path: '^src/core/db/schema/' },
    },
    {
      name: 'repository-uses-own-tables',
      comment: "Only a module's own repository may query its tables (reporting reads views).",
      severity: 'error',
      from: { path: '^src/modules/([^/]+)/' },
      to: { path: '^src/core/db/schema/', pathNot: '^src/core/db/schema/($1\\.schema|columns)\\.ts$' },
    },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } } },
    { name: 'no-unresolvable', severity: 'error', from: {}, to: { couldNotResolve: true } },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
    },
  },
};
