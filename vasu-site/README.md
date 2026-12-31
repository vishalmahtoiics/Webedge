# vasu.vishalmahto.com

The public site, for shared PHP hosting. `public/` is the subdomain's folder,
uploaded file by file; there is no build step.

The host accepts no incoming WebSockets and has no PostgreSQL, so the panel in
this repository cannot run there. Talking in the browser will go through the PHP
panel's `/api/assistant` instead, once that exists.
