# Fix: Storage 404 Error (Proxy)

## Problem
When uploading images, the proxy returns 404:
```
POST https://tok-proxy2-k1lame.msk1.amvera.tech/storage/v1/... 404 (Not Found)
SyntaxError: Unexpected token 'o', "not found" is not valid JSON
```

## Cause
The proxy (`shronshiki-proxy` on Amvera) only allows `/auth/v1/` and `/rest/v1/` prefixes.
Supabase Storage API uses `/storage/v1/` which is not in the allowed list.

## Fix Required
In the `shronshiki-proxy` repository (lazutenkova64/shronshiki-proxy):

### File: `proxy.ts`

Find the `ALLOWED_PREFIXES` array and add `/storage/v1/`:

```typescript
const ALLOWED_PREFIXES = [
    '/auth/v1/',
    '/rest/v1/',
    '/storage/v1/',  // <-- ADD THIS LINE
];
```

### After changing:
1. Commit and push to the proxy repo
2. Redeploy the proxy on Amvera
3. Test image upload in Tok-messenger

## References
- Supabase Storage API: https://supabase.com/docs/reference/javascript/storage
- Proxy repo: https://github.com/lazutenkova64/shronshiki-proxy
