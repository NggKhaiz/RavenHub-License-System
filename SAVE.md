 # turso db show rvhz-license --url :
libsql://rvhz-license-nggkhaiz.aws-ap-south-1.turso.io
# turso db tokens create rvhz-license :
eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJpYXQiOjE3ODE5MjcwNzcsImlkIjoiMDE5ZWUzMDQtM2UwMS03NGM0LWE3OTAtNmQ3ZTMwNTNkOGY2IiwicmlkIjoiMWZlMjZkOWYtMGM3OS00YjQ5LWI5ODUtMmVmN2JmNjhjYjNkIn0.yOx9-53pdY_9NHmC2FUBA_ahGWHY4l1kqgjGhe-HJmPGroQLICXXqyAYDqNTiJf5P0aY5XM2k-mXULohFHHTBg
# node crypto-keys.cjs

✅ Keypair mới — copy 2 dòng dưới vào Environment Variables trên hosting:

PRIVATE_KEY_PEM=-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIJRHwrO27tnlGJaIvWO6JVJjYiSrFJ9+fqjTf4b+PWVb\n-----END PRIVATE KEY-----\n
PUBLIC_KEY_PEM=-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAwoQL/SxFFJis49y2XdMycfc5cRcRWqax3UKB2OxB8l8=\n-----END PUBLIC KEY-----\n

⚠️  Lưu PRIVATE_KEY_PEM ở chỗ an toàn riêng. Mất key = mọi token cũ không dùng được nữa.                                                                                                                                         10:14

// npx repomix --style markdown --remove-comments --remove-empty-lines 
// npx repomix --remove-comments --remove-empty-lines --style markdown --copy
// ("xml" | "markdown" | "json" | "plain")

// SKILL.md Config Dòng đầu :
---
name: my-project-skill
description: Codebase context for Claude
---
