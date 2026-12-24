---
'@asenajs/asena': patch
---

The component scan orders file names by code unit instead of `localeCompare`: upper case before lower case (`UserService.ts` before `authGuard.ts`), and letters outside ASCII after `z`. Files are imported in this order, so components that do not depend on each other can be registered and started in another order than before.
