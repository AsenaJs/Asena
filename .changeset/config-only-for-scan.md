---
'@asenajs/asena': patch
---

`AsenaServerFactory.create` reads `asena-config.ts` only when it has to scan for components. With a `components` list, and in an application built by `asena build`, the file is no longer searched for or imported at startup.
