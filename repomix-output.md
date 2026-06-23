This file is a merged representation of the entire codebase, combined into a single document by Repomix.
The content has been processed where comments have been removed, empty lines have been removed.

# File Summary

## Purpose
This file contains a packed representation of the entire repository's contents.
It is designed to be easily consumable by AI systems for analysis, code review,
or other automated processes.

## File Format
The content is organized as follows:
1. This summary section
2. Repository information
3. Directory structure
4. Repository files (if enabled)
5. Multiple file entries, each consisting of:
  a. A header with the file path (## File: path/to/file)
  b. The full contents of the file in a code block

## Usage Guidelines
- This file should be treated as read-only. Any changes should be made to the
  original repository files, not this packed version.
- When processing this file, use the file path to distinguish
  between different files in the repository.
- Be aware that this file may contain sensitive information. Handle it with
  the same level of security as you would the original repository.

## Notes
- Some files may have been excluded based on .gitignore rules and Repomix's configuration
- Binary files are not included in this packed representation. Please refer to the Repository Structure section for a complete list of file paths, including binary files
- Files matching patterns in .gitignore are excluded
- Files matching default ignore patterns are excluded
- Code comments have been removed from supported file types
- Empty lines have been removed from all files
- Files are sorted by Git change count (files with more changes are at the bottom)

# Directory Structure
```
build-tool/
  build-protected.cjs
client/
  license-client.cjs
.gitignore
admin-cli.cjs
crypto-keys.cjs
dashboard.html
db.cjs
package.json
README.md
render.yaml
SAVE.md
server.cjs
```

# Files

## File: build-tool/build-protected.cjs
````javascript
#!/usr/bin/env node
// build-protected.cjs — Đóng gói tool Node.js: nhúng license check + minify + obfuscate + xuất binary.
// CHỈ 1 FILE DUY NHẤT — license-client.cjs đã được nhúng sẵn (base64), không cần file ngoài.
//
// KHÔNG có: anti-debug, anti-hook, kill-switch tùy ý. Chỉ có license check gắn với
// 1 license key cụ thể (qua license-server) + obfuscation cấu trúc code (đổi tên biến,
// string array, control-flow flattening) để bảo vệ source — không có phần "tự vệ"
// (self-defending/debug-protection) vì các flag đó nhắm tới việc né debugger/phân tích.
//
// Dùng (bake 1 key sẵn cho 1 khách):
//   node build-protected.cjs --input mytool.cjs --output mytool \
//     --server https://your-app.onrender.com --tool m2_tool --key RVHZ-XXXX-XXXX-XXXX-XXXX \
//     --copyright "@nggkhaiz" --contact "t.me/yourhandle" \
//     --minify --obfuscate high --check-interval 60 --pkg linux,win,macos --outdir ./dist
//
// Dùng (binary generic, khách tự nhập key qua TUI):
//   node build-protected.cjs --input mytool.cjs --output mytool \
//     --server https://your-app.onrender.com --tool m2_tool --prompt-key \
//     --copyright "@nggkhaiz" --minify --obfuscate high --pkg linux,win,macos --outdir ./dist
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const LICENSE_CLIENT_SRC_B64 = 'Ly8gbGljZW5zZS1jbGllbnQuY2pzIOKAlCByYXZlbmh1YnogTGljZW5zZSBDbGllbnQKLy8gRW1iZWQgdGhpcyBpbnRvIGFueSB0b29sIGJ1aWx0IGJ5IHVuaXZlcnNhbF9idWlsZGVyLiBDYWxsIHByb3RlY3QoKSBvbmNlIGF0IHN0YXJ0dXAuCi8vCi8vIERlc2lnbjoKLy8gIC0gRmFzdCBwYXRoOiB2ZXJpZnkgY2FjaGVkIEVkMjU1MTktc2lnbmVkIHRva2VuIExPQ0FMTFkgKG5vIG5ldHdvcmssIG5vIGJsb2NraW5nKSBvbiBldmVyeSBzdGFydC4KLy8gIC0gQmFja2dyb3VuZDogcmVmcmVzaCB0b2tlbiBhZ2FpbnN0IHRoZSBsaWNlbnNlIHNlcnZlciBwZXJpb2RpY2FsbHk7IG5ldmVyIGJsb2NrcyB0aGUgYXBwLgovLyAgLSBPZmZsaW5lIGdyYWNlOiBpZiBzZXJ2ZXIgdW5yZWFjaGFibGUsIGNhY2hlZCB0b2tlbiAoc2lnbmVkIGJ5IHNlcnZlciwgY2FuJ3QgYmUgZm9yZ2VkCi8vICAgIHdpdGhvdXQgdGhlIHNlcnZlcidzIHByaXZhdGUga2V5KSBrZWVwcyB3b3JraW5nIHVudGlsIGl0cyBidWlsdC1pbiBleHBpcnkuCi8vICAtIFJldm9jYXRpb246IG5leHQgc3VjY2Vzc2Z1bCBzZXJ2ZXIgY29udGFjdCBhZnRlciBhbiBhZG1pbiByZXZva2Ugd2lsbCBmYWlsIHZhbGlkYXRpb24sCi8vICAgIGNhY2hlZCB0b2tlbiBpcyBkZWxldGVkLCBhbmQgdGhlIGFwcCBleGl0cyB3aXRoIGEgY2xlYXIgbWVzc2FnZSDigJQgbm8gc2lsZW50IGtpbGwsCi8vICAgIG5vIGluZmluaXRlIGxvb3AsIG5vIGFudGktZGVidWcgdHJpY2tzLgondXNlIHN0cmljdCc7CmNvbnN0IGNyeXB0byA9IHJlcXVpcmUoJ2NyeXB0bycpOwpjb25zdCBmcyA9IHJlcXVpcmUoJ2ZzJyk7CmNvbnN0IG9zID0gcmVxdWlyZSgnb3MnKTsKY29uc3QgcGF0aCA9IHJlcXVpcmUoJ3BhdGgnKTsKY29uc3QgaHR0cHMgPSByZXF1aXJlKCdodHRwcycpOwpjb25zdCBodHRwID0gcmVxdWlyZSgnaHR0cCcpOwoKLy8g4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQCi8vIENvcHlyaWdodCBiYW5uZXIg4oCUIGludGVudGlvbmFsbHkgbGVmdCBpbiBjbGVhcnRleHQgYXMgYSBmdW5jdGlvbiBjYWxsCi8vIGV2ZW4gYWZ0ZXIgbWluaWZ5L29iZnVzY2F0ZSwgc28gYXR0cmlidXRpb24gc3Vydml2ZXMgdGhlIGJ1aWxkIHBpcGVsaW5lLgovLyDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZAKZnVuY3Rpb24gcHJpbnRCYW5uZXIodG9vbElkLCBjb3B5cmlnaHROYW1lLCBjb250YWN0KSB7CiAgY29uc29sZS5sb2coYFx4MWJbMzZt4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSAXHgxYlswbWApOwogIGNvbnNvbGUubG9nKGBceDFiWzM2bSAgJHt0b29sSWR9IOKAlCDCqSAke2NvcHlyaWdodE5hbWV9XHgxYlswbWApOwogIGlmIChjb250YWN0KSBjb25zb2xlLmxvZyhgXHgxYlszNm0gIExpw6puIGjhu4c6ICR7Y29udGFjdH1ceDFiWzBtYCk7CiAgY29uc29sZS5sb2coYFx4MWJbMzZt4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSAXHgxYlswbWApOwp9CgpmdW5jdGlvbiBwcmludFdhdGVybWFyayhjb3B5cmlnaHROYW1lKSB7CiAgLy8gSW4gZ8OzYywga2jDtG5nIGNoaeG6v20gZMOybmcgcmnDqm5nIHF1w6EgbOG7m24g4oCUIGfhu41pIMSR4buLbmgga+G7syBjw7luZyBsw7pjIGNoZWNrIGxpY2Vuc2UuCiAgcHJvY2Vzcy5zdGRlcnIud3JpdGUoYFx4MWJbMm1bwqkgJHtjb3B5cmlnaHROYW1lfV1ceDFiWzBtXG5gKTsKfQoKLy8g4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQCi8vIEhXSUQg4oCUIHN0YWJsZSBtYWNoaW5lIGZpbmdlcnByaW50LCBubyBQSUksIG5vIGFkbWluIHJpZ2h0cyBuZWVkZWQuCi8vIOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkApmdW5jdGlvbiBnZXRIV0lEKCkgewogIGNvbnN0IHBhcnRzID0gWwogICAgb3MucGxhdGZvcm0oKSwgb3MuYXJjaCgpLCBvcy5ob3N0bmFtZSgpLAogICAgKG9zLmNwdXMoKVswXSB8fCB7fSkubW9kZWwgfHwgJycsCiAgICBvcy50b3RhbG1lbSgpLnRvU3RyaW5nKCksCiAgXTsKICByZXR1cm4gY3J5cHRvLmNyZWF0ZUhhc2goJ3NoYTI1NicpLnVwZGF0ZShwYXJ0cy5qb2luKCd8JykpLmRpZ2VzdCgnaGV4Jykuc2xpY2UoMCwgMzIpOwp9CgovLyDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZAKLy8gTG9jYWwgdG9rZW4gc3RvcmFnZSDigJQgb25lIHNpZ25lZCB0b2tlbiBwZXIgbWFjaGluZS90b29sLgovLyDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZAKZnVuY3Rpb24gdG9rZW5QYXRoKHRvb2xJZCkgewogIGNvbnN0IGRpciA9IHBhdGguam9pbihvcy5ob21lZGlyKCksICcuY29uZmlnJywgJ3JhdmVuaHViei1saWNlbnNlJyk7CiAgZnMubWtkaXJTeW5jKGRpciwgeyByZWN1cnNpdmU6IHRydWUsIG1vZGU6IDBvNzAwIH0pOwogIHJldHVybiBwYXRoLmpvaW4oZGlyLCBgJHt0b29sSWR9LnRva2VuYCk7Cn0KZnVuY3Rpb24gc2F2ZVRva2VuKHRvb2xJZCwgdG9rZW4pIHsKICB0cnkgeyBmcy53cml0ZUZpbGVTeW5jKHRva2VuUGF0aCh0b29sSWQpLCB0b2tlbiwgeyBtb2RlOiAwbzYwMCB9KTsgfSBjYXRjaCAoZSkge30KfQpmdW5jdGlvbiBsb2FkVG9rZW4odG9vbElkKSB7CiAgdHJ5IHsgcmV0dXJuIGZzLnJlYWRGaWxlU3luYyh0b2tlblBhdGgodG9vbElkKSwgJ3V0ZjgnKTsgfSBjYXRjaCAoZSkgeyByZXR1cm4gbnVsbDsgfQp9CmZ1bmN0aW9uIGRlbGV0ZVRva2VuKHRvb2xJZCkgewogIHRyeSB7IGZzLnVubGlua1N5bmModG9rZW5QYXRoKHRvb2xJZCkpOyB9IGNhdGNoIChlKSB7fQp9CgovLyDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZAKLy8gVG9rZW4gdmVyaWZpY2F0aW9uIOKAlCBwdXJlIGxvY2FsIGNyeXB0bywgbm8gbmV0d29yayBuZWVkZWQuCi8vIOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkApmdW5jdGlvbiB2ZXJpZnlUb2tlbih0b2tlbiwgcHVibGljS2V5UGVtLCBleHBlY3RlZFRvb2xJZCwgZXhwZWN0ZWRId2lkKSB7CiAgaWYgKCF0b2tlbiB8fCB0eXBlb2YgdG9rZW4gIT09ICdzdHJpbmcnIHx8ICF0b2tlbi5pbmNsdWRlcygnLicpKSByZXR1cm4geyBvazogZmFsc2UsIHJlYXNvbjogJ21hbGZvcm1lZCcgfTsKICBjb25zdCBbcGF5bG9hZEI2NCwgc2lnQjY0XSA9IHRva2VuLnNwbGl0KCcuJyk7CiAgbGV0IHBheWxvYWQ7CiAgdHJ5IHsgcGF5bG9hZCA9IEpTT04ucGFyc2UoQnVmZmVyLmZyb20ocGF5bG9hZEI2NCwgJ2Jhc2U2NHVybCcpLnRvU3RyaW5nKCd1dGY4JykpOyB9CiAgY2F0Y2ggKGUpIHsgcmV0dXJuIHsgb2s6IGZhbHNlLCByZWFzb246ICdtYWxmb3JtZWRfcGF5bG9hZCcgfTsgfQoKICBsZXQgc2lnT2sgPSBmYWxzZTsKICB0cnkgewogICAgY29uc3QgcHViID0gY3J5cHRvLmNyZWF0ZVB1YmxpY0tleShwdWJsaWNLZXlQZW0pOwogICAgc2lnT2sgPSBjcnlwdG8udmVyaWZ5KG51bGwsIEJ1ZmZlci5mcm9tKHBheWxvYWRCNjQpLCBwdWIsIEJ1ZmZlci5mcm9tKHNpZ0I2NCwgJ2Jhc2U2NHVybCcpKTsKICB9IGNhdGNoIChlKSB7IHJldHVybiB7IG9rOiBmYWxzZSwgcmVhc29uOiAndmVyaWZ5X2Vycm9yJyB9OyB9CiAgaWYgKCFzaWdPaykgcmV0dXJuIHsgb2s6IGZhbHNlLCByZWFzb246ICdiYWRfc2lnbmF0dXJlJyB9OwoKICBpZiAocGF5bG9hZC50b29sSWQgIT09IGV4cGVjdGVkVG9vbElkKSByZXR1cm4geyBvazogZmFsc2UsIHJlYXNvbjogJ3dyb25nX3Rvb2wnIH07CiAgaWYgKHBheWxvYWQuaHdpZCAhPT0gZXhwZWN0ZWRId2lkKSByZXR1cm4geyBvazogZmFsc2UsIHJlYXNvbjogJ3dyb25nX21hY2hpbmUnIH07CiAgaWYgKERhdGUubm93KCkgPiBwYXlsb2FkLmV4cCkgcmV0dXJuIHsgb2s6IGZhbHNlLCByZWFzb246ICdleHBpcmVkJyB9OwogIHJldHVybiB7IG9rOiB0cnVlLCBwYXlsb2FkIH07Cn0KCi8vIOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkAovLyBTYXZlZCBrZXkgZmlsZSDigJQgZm9yICJnZW5lcmljIGJpbmFyeSIgbW9kZSAoLS1wcm9tcHQta2V5KToga2V5IG5nxrDhu51pIGTDuW5nCi8vIHThu7Egbmjhuq1wIMSRxrDhu6NjIGzGsHUgbOG6oWksIGtow7RuZyBj4bqnbiBuaOG6rXAgbOG6oWkgbeG7l2kgbOG6p24gY2jhuqF5LgovLyDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZDilZAKZnVuY3Rpb24ga2V5UGF0aCh0b29sSWQpIHsKICBjb25zdCBkaXIgPSBwYXRoLmpvaW4ob3MuaG9tZWRpcigpLCAnLmNvbmZpZycsICdyYXZlbmh1YnotbGljZW5zZScpOwogIGZzLm1rZGlyU3luYyhkaXIsIHsgcmVjdXJzaXZlOiB0cnVlLCBtb2RlOiAwbzcwMCB9KTsKICByZXR1cm4gcGF0aC5qb2luKGRpciwgYCR7dG9vbElkfS5rZXlgKTsKfQpmdW5jdGlvbiBzYXZlS2V5KHRvb2xJZCwga2V5KSB7CiAgdHJ5IHsgZnMud3JpdGVGaWxlU3luYyhrZXlQYXRoKHRvb2xJZCksIGtleSwgeyBtb2RlOiAwbzYwMCB9KTsgfSBjYXRjaCAoZSkge30KfQpmdW5jdGlvbiBsb2FkU2F2ZWRLZXkodG9vbElkKSB7CiAgdHJ5IHsgcmV0dXJuIGZzLnJlYWRGaWxlU3luYyhrZXlQYXRoKHRvb2xJZCksICd1dGY4JykudHJpbSgpOyB9IGNhdGNoIChlKSB7IHJldHVybiBudWxsOyB9Cn0KCi8vIOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkOKVkAovLyBUVUkgbmjhuq1wIGtleSDigJQgYm9yZGVyZWQgQU5TSSBwcm9tcHQsIHZhbGlkYXRlIG5nYXkgduG7m2kgc2VydmVyLCByZXRyeSB04buRaSDEkWEgMyBs4bqnbi4KLy8g4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQ4pWQCmZ1bmN0aW9uIGFza0xpbmUocmwsIHF1ZXN0aW9uKSB7CiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7IHJsLnF1ZXN0aW9uKHF1ZXN0aW9uLCAoYW5zd2VyKSA9PiByZXNvbHZlKGFuc3dlci50cmltKCkpKTsgfSk7Cn0KCmFzeW5jIGZ1bmN0aW9uIHByb21wdEZvcktleSh0b29sSWQsIHNlcnZlclVybCwgaHdpZCwgY29weXJpZ2h0TmFtZSwgY29udGFjdCkgewogIGNvbnN0IE1TRyA9IHJlYXNvbk1lc3NhZ2VzKGNvcHlyaWdodE5hbWUsIGNvbnRhY3QpOwogIGNvbnN0IEMgPSB7IHJlc2V0OiAnXHgxYlswbScsIG1hdXZlOiAnXHgxYlszNW0nLCB0ZXh0OiAnXHgxYls5N20nLCBkaW06ICdceDFiWzkwbScsIHJlZDogJ1x4MWJbOTFtJywgZ3JlZW46ICdceDFiWzkybScgfTsKICBjb25zb2xlLmxvZyhgXG4ke0MubWF1dmV94pWt4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pWuJHtDLnJlc2V0fWApOwogIGNvbnNvbGUubG9nKGAke0MubWF1dmV94pSCJHtDLnJlc2V0fSAg8J+UkSAgJHtDLnRleHR9S8OtY2ggaG/huqF0IGxpY2Vuc2UgY2hvICIke3Rvb2xJZH0iJHtDLnJlc2V0fWApOwogIGNvbnNvbGUubG9nKGAke0MubWF1dmV94pSCJHtDLnJlc2V0fSAgJHtDLmRpbX3EkOG7i25oIGThuqFuZzogUlZIWi1YWFhYLVhYWFgtWFhYWC1YWFhYJHtDLnJlc2V0fWApOwogIGNvbnNvbGUubG9nKGAke0MubWF1dmV94pWw4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pWvJHtDLnJlc2V0fVxuYCk7CgogIGNvbnN0IHJsID0gcmVxdWlyZSgncmVhZGxpbmUnKS5jcmVhdGVJbnRlcmZhY2UoeyBpbnB1dDogcHJvY2Vzcy5zdGRpbiwgb3V0cHV0OiBwcm9jZXNzLnN0ZG91dCB9KTsKICBmb3IgKGxldCBhdHRlbXB0ID0gMTsgYXR0ZW1wdCA8PSAzOyBhdHRlbXB0KyspIHsKICAgIGNvbnN0IGlucHV0ID0gYXdhaXQgYXNrTGluZShybCwgYCAgTGljZW5zZSBrZXkgKGzhuqduICR7YXR0ZW1wdH0vMyk6IGApOwogICAgaWYgKCFpbnB1dCkgeyBjb25zb2xlLmxvZyhgJHtDLnJlZH0gIOKGkiBUcuG7kW5nLCB0aOG7rSBs4bqhaS4ke0MucmVzZXR9YCk7IGNvbnRpbnVlOyB9CiAgICBwcm9jZXNzLnN0ZG91dC53cml0ZSgnICDEkGFuZyB4w6FjIG1pbmguLi4nKTsKICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHN5bmNXaXRoU2VydmVyKHNlcnZlclVybCwgdG9vbElkLCBpbnB1dCwgaHdpZCk7CiAgICBpZiAocmVzdWx0LnZhbGlkKSB7CiAgICAgIGNvbnNvbGUubG9nKGBcciAgJHtDLmdyZWVufeKckyBLZXkgaOG7o3AgbOG7hyDigJQgxJHDoyBsxrB1LCBs4bqnbiBzYXUga2jDtG5nIGPhuqduIG5o4bqtcCBs4bqhaS4ke0MucmVzZXR9ICAgICAgICAgIGApOwogICAgICBzYXZlS2V5KHRvb2xJZCwgaW5wdXQpOwogICAgICBybC5jbG9zZSgpOwogICAgICByZXR1cm4geyBrZXk6IGlucHV0LCByZXN1bHQgfTsKICAgIH0KICAgIGNvbnNvbGUubG9nKGBcciAgJHtDLnJlZH3inJcgJHtNU0dbcmVzdWx0LnJlYXNvbl0gfHwgJ0tleSBraMO0bmcgaOG7o3AgbOG7hyAoJyArIHJlc3VsdC5yZWFzb24gKyAnKS4nfSR7Qy5yZXNldH0gICAgICAgICAgYCk7CiAgfQogIHJsLmNsb3NlKCk7CiAgY29uc29sZS5lcnJvcihgJHtDLnJlZH1cbiAgxJDDoyB0aOG7rSAzIGzhuqduIGtow7RuZyB0aMOgbmggY8O0bmcuIFRob8OhdC4ke0MucmVzZXR9YCk7CiAgcHJvY2Vzcy5leGl0KDEpOwp9CgoKZnVuY3Rpb24gcG9zdEpTT04oc2VydmVyVXJsLCB1cmxQYXRoLCBib2R5LCB0aW1lb3V0TXMgPSA2MDAwKSB7CiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7CiAgICBsZXQgdTsKICAgIHRyeSB7IHUgPSBuZXcgVVJMKHVybFBhdGgsIHNlcnZlclVybCk7IH0gY2F0Y2ggKGUpIHsgcmV0dXJuIHJlc29sdmUoeyBvazogZmFsc2UsIGVycm9yOiAnYmFkX3VybCcgfSk7IH0KICAgIGNvbnN0IHRyYW5zcG9ydCA9IHUucHJvdG9jb2wgPT09ICdodHRwczonID8gaHR0cHMgOiBodHRwOwogICAgY29uc3QgZGF0YSA9IEJ1ZmZlci5mcm9tKEpTT04uc3RyaW5naWZ5KGJvZHkpKTsKICAgIGNvbnN0IHJlcSA9IHRyYW5zcG9ydC5yZXF1ZXN0KHUsIHsKICAgICAgbWV0aG9kOiAnUE9TVCcsCiAgICAgIGhlYWRlcnM6IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJywgJ2NvbnRlbnQtbGVuZ3RoJzogZGF0YS5sZW5ndGggfSwKICAgICAgdGltZW91dDogdGltZW91dE1zLAogICAgfSwgKHJlcykgPT4gewogICAgICBsZXQgY2h1bmtzID0gJyc7CiAgICAgIHJlcy5vbignZGF0YScsIGMgPT4gY2h1bmtzICs9IGMpOwogICAgICByZXMub24oJ2VuZCcsICgpID0+IHsKICAgICAgICB0cnkgeyByZXNvbHZlKHsgb2s6IHRydWUsIHN0YXR1czogcmVzLnN0YXR1c0NvZGUsIGJvZHk6IEpTT04ucGFyc2UoY2h1bmtzKSB9KTsgfQogICAgICAgIGNhdGNoIChlKSB7IHJlc29sdmUoeyBvazogZmFsc2UsIGVycm9yOiAnYmFkX3Jlc3BvbnNlJyB9KTsgfQogICAgICB9KTsKICAgIH0pOwogICAgcmVxLm9uKCdlcnJvcicsICgpID0+IHJlc29sdmUoeyBvazogZmFsc2UsIGVycm9yOiAnbmV0d29yaycgfSkpOwogICAgcmVxLm9uKCd0aW1lb3V0JywgKCkgPT4geyByZXEuZGVzdHJveSgpOyByZXNvbHZlKHsgb2s6IGZhbHNlLCBlcnJvcjogJ3RpbWVvdXQnIH0pOyB9KTsKICAgIHJlcS53cml0ZShkYXRhKTsKICAgIHJlcS5lbmQoKTsKICB9KTsKfQoKYXN5bmMgZnVuY3Rpb24gc3luY1dpdGhTZXJ2ZXIoc2VydmVyVXJsLCB0b29sSWQsIGxpY2Vuc2VLZXksIGh3aWQpIHsKICAvLyB0cnkgdmFsaWRhdGUgZmlyc3QgKGFscmVhZHktYm91bmQgbWFjaGluZSk7IGZhbGwgYmFjayB0byBhY3RpdmF0ZSAoZmlyc3QgcnVuIC8gZnJlc2ggc2xvdCkKICBsZXQgcmVzID0gYXdhaXQgcG9zdEpTT04oc2VydmVyVXJsLCAnL2FwaS92MS92YWxpZGF0ZScsIHsgbGljZW5zZUtleSwgaHdpZCwgdG9vbElkIH0pOwogIGlmIChyZXMub2sgJiYgcmVzLmJvZHkgJiYgcmVzLmJvZHkudmFsaWQpIHJldHVybiByZXMuYm9keTsKICByZXMgPSBhd2FpdCBwb3N0SlNPTihzZXJ2ZXJVcmwsICcvYXBpL3YxL2FjdGl2YXRlJywgeyBsaWNlbnNlS2V5LCBod2lkLCB0b29sSWQgfSk7CiAgaWYgKHJlcy5vayAmJiByZXMuYm9keSkgcmV0dXJuIHJlcy5ib2R5OwogIHJldHVybiB7IHZhbGlkOiBmYWxzZSwgcmVhc29uOiAndW5yZWFjaGFibGUnIH07Cn0KCmZ1bmN0aW9uIHJlYXNvbk1lc3NhZ2VzKGNvcHlyaWdodE5hbWUsIGNvbnRhY3QpIHsKICBjb25zdCBjb250YWN0TGluZSA9IGNvbnRhY3QgPyBgICgke2NvbnRhY3R9KWAgOiAnJzsKICByZXR1cm4gewogICAgcmV2b2tlZDogYExpY2Vuc2UgxJHDoyBi4buLIHRodSBo4buTaS4gTGnDqm4gaOG7hyAke2NvcHlyaWdodE5hbWV9JHtjb250YWN0TGluZX0gxJHhu4MgZ2lhIGjhuqFuLmAsCiAgICBleHBpcmVkOiBgTGljZW5zZSDEkcOjIGjhur90IGjhuqFuLiBMacOqbiBo4buHICR7Y29weXJpZ2h0TmFtZX0ke2NvbnRhY3RMaW5lfSDEkeG7gyBnaWEgaOG6oW4uYCwKICAgIGh3aWRfbm90X2F1dGhvcml6ZWQ6IGBMaWNlbnNlIG7DoHkgxJHDoyBn4bqvbiB24bubaSBtw6F5IGtow6FjLiBMacOqbiBo4buHICR7Y29weXJpZ2h0TmFtZX0ke2NvbnRhY3RMaW5lfSDEkeG7gyByZXNldCBIV0lELmAsCiAgICBtYXhfYWN0aXZhdGlvbnNfcmVhY2hlZDogJ0xpY2Vuc2UgxJHDoyDEkeG6oXQgZ2nhu5tpIGjhuqFuIHPhu5EgbcOheSBrw61jaCBob+G6oXQuJywKICAgIGtleV9ub3RfZm91bmQ6ICdMaWNlbnNlIGtleSBraMO0bmcgaOG7o3AgbOG7hy4nLAogICAgd3JvbmdfdG9vbDogJ0xpY2Vuc2Uga2V5IGtow7RuZyBkw7luZyDEkcaw4bujYyBjaG8gdG9vbCBuw6B5LicsCiAgfTsKfQoKLyoqCiAqIENhbGwgb25jZSBhdCB0aGUgdG9wIG9mIHlvdXIgYnVpbHQgdG9vbC4KICogQHBhcmFtIHtPYmplY3R9IG9wdHMKICogQHBhcmFtIHtzdHJpbmd9IG9wdHMuc2VydmVyVXJsICAgLSBlLmcuICdodHRwczovL2xpY2Vuc2UueW91cmRvbWFpbi5jb20nCiAqIEBwYXJhbSB7c3RyaW5nfSBvcHRzLnRvb2xJZCAgICAgIC0gbWF0Y2hlcyB0b29sSWQgdXNlZCB3aGVuIHRoZSBrZXkgd2FzIGNyZWF0ZWQKICogQHBhcmFtIHtzdHJpbmd9IFtvcHRzLmxpY2Vuc2VLZXldIC0gdGhlIFJWSFotWFhYWC0uLi4ga2V5IChvbWl0IMSR4buDIGjhu49pIHF1YSBUVUkpCiAqIEBwYXJhbSB7c3RyaW5nfSBvcHRzLnB1YmxpY0tleVBlbSAtIHNlcnZlcidzIEVkMjU1MTkgcHVibGljIGtleQogKiBAcGFyYW0ge3N0cmluZ30gW29wdHMuY29weXJpZ2h0TmFtZT0ncmF2ZW5odWJ6J10gLSB0w6puIGhp4buHbiDhu58gYmFubmVyICsgd2F0ZXJtYXJrCiAqIEBwYXJhbSB7c3RyaW5nfSBbb3B0cy5jb250YWN0XSAgICAtIHRow7RuZyB0aW4gbGnDqm4gaOG7hyBoaeG7h24ga8OobSBjb3B5cmlnaHQgKHZkIHRlbGVncmFtKQogKiBAcGFyYW0ge251bWJlcn0gW29wdHMucmVmcmVzaEludGVydmFsTXM9NjAwMDBdIC0gY2h1IGvhu7MgY2hlY2sgbOG6oWkgduG7m2kgc2VydmVyICht4bq3YyDEkeG7i25oIDEgcGjDunQg4oCUIGfhuqduIHJlYWwtdGltZSkKICogQHBhcmFtIHtib29sZWFufSBbb3B0cy53YXRlcm1hcms9dHJ1ZV0gLSBjw7MgaW4gd2F0ZXJtYXJrIGfDs2MgxJHhu4tuaCBr4buzIGtow7RuZwogKi8KYXN5bmMgZnVuY3Rpb24gcHJvdGVjdChvcHRzKSB7CiAgY29uc3QgewogICAgc2VydmVyVXJsLCB0b29sSWQsIHB1YmxpY0tleVBlbSwKICAgIGNvcHlyaWdodE5hbWUgPSAncmF2ZW5odWJ6JywgY29udGFjdCA9ICcnLAogICAgcmVmcmVzaEludGVydmFsTXMgPSA2MDAwMCwgd2F0ZXJtYXJrID0gdHJ1ZSwKICB9ID0gb3B0czsKICBjb25zdCBNU0cgPSByZWFzb25NZXNzYWdlcyhjb3B5cmlnaHROYW1lLCBjb250YWN0KTsKICBwcmludEJhbm5lcih0b29sSWQsIGNvcHlyaWdodE5hbWUsIGNvbnRhY3QpOwogIGNvbnN0IGh3aWQgPSBnZXRIV0lEKCk7CgogIC8vIGxpY2Vuc2VLZXkgY8OzIHRo4buDOiAoYSkgYmFrZWQgc+G6tW4gbMO6YyBidWlsZCwgKGIpIMSRw6MgbMawdSB04burIGzhuqduIG5o4bqtcCB0csaw4bubYywgKGMpIGNoxrBhIGPDsyAtPiBo4buPaSBxdWEgVFVJCiAgbGV0IGxpY2Vuc2VLZXkgPSBvcHRzLmxpY2Vuc2VLZXkgfHwgbG9hZFNhdmVkS2V5KHRvb2xJZCk7CiAgbGV0IHJlc3VsdDsKCiAgaWYgKCFsaWNlbnNlS2V5KSB7CiAgICBjb25zdCBwcm9tcHRlZCA9IGF3YWl0IHByb21wdEZvcktleSh0b29sSWQsIHNlcnZlclVybCwgaHdpZCwgY29weXJpZ2h0TmFtZSwgY29udGFjdCk7CiAgICBsaWNlbnNlS2V5ID0gcHJvbXB0ZWQua2V5OwogICAgcmVzdWx0ID0gcHJvbXB0ZWQucmVzdWx0OyAvLyDEkcOjIHZhbGlkYXRlIHRyb25nIGzDumMgbmjhuq1wLCBraOG7j2kgZ+G7jWkgbOG6oWkKICB9IGVsc2UgewogICAgLy8gU2VjdXJpdHktZmlyc3Q6IEFMV0FZUyB0cnkgdGhlIHNlcnZlciBiZWZvcmUgbGV0dGluZyB0aGUgYXBwIHByb2NlZWQuCiAgICByZXN1bHQgPSBhd2FpdCBzeW5jV2l0aFNlcnZlcihzZXJ2ZXJVcmwsIHRvb2xJZCwgbGljZW5zZUtleSwgaHdpZCk7CiAgfQoKICBpZiAocmVzdWx0LnZhbGlkKSB7CiAgICBzYXZlVG9rZW4odG9vbElkLCByZXN1bHQudG9rZW4pOwogIH0gZWxzZSBpZiAocmVzdWx0LnJlYXNvbiA9PT0gJ3VucmVhY2hhYmxlJykgewogICAgY29uc3QgY2FjaGVkID0gbG9hZFRva2VuKHRvb2xJZCk7CiAgICBjb25zdCBjYWNoZWRDaGVjayA9IGNhY2hlZCA/IHZlcmlmeVRva2VuKGNhY2hlZCwgcHVibGljS2V5UGVtLCB0b29sSWQsIGh3aWQpIDogeyBvazogZmFsc2UgfTsKICAgIGlmICghY2FjaGVkQ2hlY2sub2spIHsKICAgICAgY29uc29sZS5lcnJvcihgXHgxYls5MW1bTElDRU5TRV0gS2jDtG5nIHRo4buDIGvhur90IG7hu5FpIHNlcnZlciBsaWNlbnNlIHbDoCBraMO0bmcgY8OzIGNhY2hlIGjhu6NwIGzhu4cuIFZ1aSBsw7JuZyBraeG7g20gdHJhIG3huqFuZy5ceDFiWzBtYCk7CiAgICAgIHByb2Nlc3MuZXhpdCgxKTsKICAgIH0KICAgIGNvbnNvbGUud2FybihgXHgxYls5M21bTElDRU5TRV0gU2VydmVyIGtow7RuZyBwaOG6o24gaOG7k2kg4oCUIGNo4bqheSBvZmZsaW5lIGLhurFuZyB0b2tlbiDEkcOjIGzGsHUgKGPDsm4gaOG6oW4gdOG7m2kgJHtuZXcgRGF0ZShjYWNoZWRDaGVjay5wYXlsb2FkLmV4cCkudG9Mb2NhbGVTdHJpbmcoKX0pLlx4MWJbMG1gKTsKICB9IGVsc2UgewogICAgY29uc29sZS5lcnJvcihgXHgxYls5MW1bTElDRU5TRV0gJHtNU0dbcmVzdWx0LnJlYXNvbl0gfHwgJ0xpY2Vuc2Uga2jDtG5nIGjhu6NwIGzhu4cgKCcgKyByZXN1bHQucmVhc29uICsgJykuJ31ceDFiWzBtYCk7CiAgICBkZWxldGVUb2tlbih0b29sSWQpOwogICAgcHJvY2Vzcy5leGl0KDEpOwogIH0KCiAgLy8gQmFja2dyb3VuZCByZWZyZXNoIOKAlCBn4bqnbiByZWFsLXRpbWUgKG3hurdjIMSR4buLbmggNjBzKTogcmV2b2tlIHRyw6puIHNlcnZlciBz4bq9IGPhuq90IHRvb2wKICAvLyB0cm9uZyB2w7JuZyB04buRaSDEkWEgMSBjaHUga+G7sywga2jDtG5nIGPhuqduIMSR4bujaSB0b29sIHThu7Ega2jhu59pIMSR4buZbmcgbOG6oWkuIEtow7RuZyBibG9jayBsdeG7k25nIGNow61uaC4KICBjb25zdCBkb0JhY2tncm91bmRTeW5jID0gYXN5bmMgKCkgPT4gewogICAgaWYgKHdhdGVybWFyaykgcHJpbnRXYXRlcm1hcmsoY29weXJpZ2h0TmFtZSk7CiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzeW5jV2l0aFNlcnZlcihzZXJ2ZXJVcmwsIHRvb2xJZCwgbGljZW5zZUtleSwgaHdpZCk7CiAgICBpZiAocmVzdWx0LnZhbGlkKSB7IHNhdmVUb2tlbih0b29sSWQsIHJlc3VsdC50b2tlbik7IHJldHVybjsgfQogICAgaWYgKHJlc3VsdC5yZWFzb24gPT09ICd1bnJlYWNoYWJsZScpIHJldHVybjsgLy8gb2ZmbGluZSBncmFjZToga2VlcCB1c2luZyBjYWNoZWQgdG9rZW4KICAgIC8vIFNlcnZlciBleHBsaWNpdGx5IHNheXMgbm8gKHJldm9rZWQvZXhwaXJlZC9od2lkIG1pc21hdGNoKSDigJQgY+G6r3QgbmdheSBs4bqtcCB04bupYy4KICAgIGNvbnNvbGUuZXJyb3IoYFx4MWJbOTFtW0xJQ0VOU0VdICR7TVNHW3Jlc3VsdC5yZWFzb25dIHx8ICdMaWNlbnNlIGtow7RuZyBjw7JuIGjhu6NwIGzhu4cuJ31ceDFiWzBtYCk7CiAgICBkZWxldGVUb2tlbih0b29sSWQpOwogICAgcHJvY2Vzcy5leGl0KDEpOwogIH07CiAgY29uc3QgdGltZXIgPSBzZXRJbnRlcnZhbChkb0JhY2tncm91bmRTeW5jLCByZWZyZXNoSW50ZXJ2YWxNcyk7CiAgdGltZXIudW5yZWYoKTsgLy8ga2jDtG5nIGdp4buvIHByb2Nlc3Mgc+G7kW5nIGNo4buJIHbDrCB0aW1lciBuw6B5IOKAlCB0b29sIHThu7EgdGhvw6F0IHThu7Egbmhpw6puIHbhuqtuIGhv4bqhdCDEkeG7mW5nIGLDrG5oIHRoxrDhu51uZwp9Cgo=';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) { out[key] = true; }
      else { out[key] = next; i++; }
    }
  }
  return out;
}

function fail(msg) {
  console.error(`❌ ${msg}`);
  process.exit(1);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const required = ['input', 'output', 'server', 'tool'];
  for (const r of required) {
    if (!args[r]) fail(`Thiếu --${r}. Xem usage: node build-protected.cjs --help`);
  }
  if (!args.key && !args['prompt-key']) {
    fail(`Cần --key <RVHZ-...> (bake sẵn 1 key cho 1 khách) HOẶC --prompt-key (binary generic, khách tự nhập key qua TUI).`);
  }
  if (args.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 19).join('\n'));
    return;
  }

  const inputPath = path.resolve(args.input);
  if (!fs.existsSync(inputPath)) fail(`Không tìm thấy file input: ${inputPath}`);

  const outDir = path.resolve(args.outdir || './dist');
  fs.mkdirSync(outDir, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvhz_build_'));
  console.log(`📁 Temp: ${tmpDir}`);

  // ── 1. Lấy public key từ license server (1 lần, tự động) ──
  console.log('🔑 Lấy public key từ license server...');
  let publicKeyPem;
  try {
    const res = await fetch(new URL('/api/v1/public-key', args.server));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    publicKeyPem = await res.text();
    if (!publicKeyPem.includes('BEGIN PUBLIC KEY')) throw new Error('Response không phải PEM hợp lệ');
  } catch (e) {
    fail(`Không lấy được public key từ ${args.server}/api/v1/public-key — ${e.message}`);
  }
  console.log('✅ Public key OK');

  // ── 2. Giải mã license-client.cjs đã nhúng sẵn + lệnh protect() vào trước source gốc ──
  const licenseClientSrc = Buffer.from(LICENSE_CLIENT_SRC_B64, 'base64').toString('utf8');

  let originalSrc = fs.readFileSync(inputPath, 'utf8');
  originalSrc = originalSrc.replace(/^#!.*\n/, '');

  const copyrightName = args.copyright || 'ravenhubz';
  const contact = args.contact || '';
  const checkIntervalMs = (parseInt(args['check-interval'], 10) || 60) * 1000;

  const combined = `#!/usr/bin/env node
'use strict';
// ═══════════════ license protection (auto-injected, không sửa tay) ═══════════════
const __rvhzLicense = (() => {
${licenseClientSrc}
  return { protect };
})();

(async () => {
  await __rvhzLicense.protect({
    serverUrl: ${JSON.stringify(args.server)},
    toolId: ${JSON.stringify(args.tool)},
    ${args.key ? `licenseKey: ${JSON.stringify(args.key)},` : '// licenseKey: không bake sẵn — TUI sẽ hỏi người dùng (chế độ --prompt-key)'}
    publicKeyPem: ${JSON.stringify(publicKeyPem)},
    copyrightName: ${JSON.stringify(copyrightName)},
    contact: ${JSON.stringify(contact)},
    refreshIntervalMs: ${JSON.stringify(checkIntervalMs)},
  });
  // ═══════════════ source gốc của bạn bắt đầu từ đây ═══════════════
${originalSrc}
})().catch(err => { console.error('💥', err && err.message || err); process.exit(1); });
`;

  const protectedPath = path.join(tmpDir, 'protected.cjs');
  fs.writeFileSync(protectedPath, combined);
  console.log(`✅ Đã nhúng license check vào: ${path.basename(protectedPath)}`);

  let currentFile = protectedPath;

  // ── 3. Minify (tùy chọn) ──
  if (args.minify) {
    console.log('📦 Minifying (esbuild)...');
    const minPath = path.join(tmpDir, 'minified.cjs');
    const esbuildBin = path.join(__dirname, 'node_modules', '.bin', 'esbuild');
    execFileSync(esbuildBin, [currentFile, '--outfile=' + minPath, '--minify', '--platform=node', '--target=node18'], { stdio: 'inherit' });
    currentFile = minPath;
    console.log('✅ Minified');
  }

  // ── 4. Obfuscate (tùy chọn) — CHỈ cấu trúc code, KHÔNG anti-debug/self-defending ──
  if (args.obfuscate) {
    const level = String(args.obfuscate).toLowerCase();
    const presets = {
      low:    ['--compact', 'true', '--identifier-names-generator', 'hexadecimal'],
      medium: ['--compact', 'true', '--identifier-names-generator', 'hexadecimal',
               '--control-flow-flattening', 'true', '--control-flow-flattening-threshold', '0.5',
               '--string-array', 'true', '--string-array-threshold', '0.7',
               '--string-array-encoding', 'base64'],
      high:   ['--compact', 'true', '--identifier-names-generator', 'hexadecimal',
               '--control-flow-flattening', 'true', '--control-flow-flattening-threshold', '0.8',
               '--string-array', 'true', '--string-array-threshold', '1',
               '--string-array-encoding', 'base64', '--string-array-rotate', 'true',
               '--dead-code-injection', 'true', '--dead-code-injection-threshold', '0.3'],
    };
    const flags = presets[level];
    if (!flags) fail(`--obfuscate phải là low|medium|high (đang là "${level}")`);
    console.log(`🔀 Obfuscating (${level})...`);
    const obfPath = path.join(tmpDir, 'obfuscated.cjs');
    const obfBin = path.join(__dirname, 'node_modules', '.bin', 'javascript-obfuscator');
    execFileSync(obfBin, [currentFile, '--output', obfPath, ...flags], { stdio: 'inherit' });
    currentFile = obfPath;
    console.log('✅ Obfuscated');
  }

  // ── 5. Copy bản .cjs cuối cùng ra outDir ──
  const finalCjsPath = path.join(outDir, args.output + '.cjs');
  fs.copyFileSync(currentFile, finalCjsPath);
  console.log(`✅ Saved: ${finalCjsPath}`);

  // ── 6. Đóng binary (tùy chọn) ──
  if (args.pkg) {
    const targetMap = { linux: 'node18-linux-x64', win: 'node18-win-x64', macos: 'node18-macos-x64' };
    const platforms = String(args.pkg).split(',').map(p => p.trim());
    const targets = [];
    for (const p of platforms) {
      if (!targetMap[p]) fail(`--pkg không hỗ trợ "${p}". Dùng: linux,win,macos`);
      targets.push(targetMap[p]);
    }
    console.log(`📦 Packaging binary (${platforms.join(', ')})...`);
    const pkgBin = path.join(__dirname, 'node_modules', '.bin', 'pkg');
    const pkgOutDir = path.join(outDir, 'binaries');
    fs.mkdirSync(pkgOutDir, { recursive: true });
    execFileSync(pkgBin, [
      currentFile, '--targets', targets.join(','), '--output', path.join(pkgOutDir, args.output),
    ], { stdio: 'inherit' });
    console.log(`✅ Binaries tại: ${pkgOutDir}`);
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('\n🎉 Done.');
}

main().catch(e => fail(e.message));
````

## File: client/license-client.cjs
````javascript
// license-client.cjs — ravenhubz License Client
// Embed this into any tool built by universal_builder. Call protect() once at startup.
//
// Design:
//  - Fast path: verify cached Ed25519-signed token LOCALLY (no network, no blocking) on every start.
//  - Background: refresh token against the license server periodically; never blocks the app.
//  - Offline grace: if server unreachable, cached token (signed by server, can't be forged
//    without the server's private key) keeps working until its built-in expiry.
//  - Revocation: next successful server contact after an admin revoke will fail validation,
//    cached token is deleted, and the app exits with a clear message — no silent kill,
//    no infinite loop, no anti-debug tricks.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const http = require('http');

// ═══════════════════════════════════════════════════════════════════
// Copyright banner — intentionally left in cleartext as a function call
// even after minify/obfuscate, so attribution survives the build pipeline.
// ═══════════════════════════════════════════════════════════════════
function printBanner(toolId, copyrightName, contact) {
  console.log(`\x1b[36m─────────────────────────────────────────────\x1b[0m`);
  console.log(`\x1b[36m  ${toolId} — © ${copyrightName}\x1b[0m`);
  if (contact) console.log(`\x1b[36m  Liên hệ: ${contact}\x1b[0m`);
  console.log(`\x1b[36m─────────────────────────────────────────────\x1b[0m`);
}

function printWatermark(copyrightName) {
  // In góc, không chiếm dòng riêng quá lớn — gọi định kỳ cùng lúc check license.
  process.stderr.write(`\x1b[2m[© ${copyrightName}]\x1b[0m\n`);
}

// ═══════════════════════════════════════════════════════════════════
// HWID — stable machine fingerprint, no PII, no admin rights needed.
// ═══════════════════════════════════════════════════════════════════
function getHWID() {
  const parts = [
    os.platform(), os.arch(), os.hostname(),
    (os.cpus()[0] || {}).model || '',
    os.totalmem().toString(),
  ];
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

// ═══════════════════════════════════════════════════════════════════
// Local token storage — one signed token per machine/tool.
// ═══════════════════════════════════════════════════════════════════
function tokenPath(toolId) {
  const dir = path.join(os.homedir(), '.config', 'ravenhubz-license');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, `${toolId}.token`);
}
function saveToken(toolId, token) {
  try { fs.writeFileSync(tokenPath(toolId), token, { mode: 0o600 }); } catch (e) {}
}
function loadToken(toolId) {
  try { return fs.readFileSync(tokenPath(toolId), 'utf8'); } catch (e) { return null; }
}
function deleteToken(toolId) {
  try { fs.unlinkSync(tokenPath(toolId)); } catch (e) {}
}

// ═══════════════════════════════════════════════════════════════════
// Token verification — pure local crypto, no network needed.
// ═══════════════════════════════════════════════════════════════════
function verifyToken(token, publicKeyPem, expectedToolId, expectedHwid) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return { ok: false, reason: 'malformed' };
  const [payloadB64, sigB64] = token.split('.');
  let payload;
  try { payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')); }
  catch (e) { return { ok: false, reason: 'malformed_payload' }; }

  let sigOk = false;
  try {
    const pub = crypto.createPublicKey(publicKeyPem);
    sigOk = crypto.verify(null, Buffer.from(payloadB64), pub, Buffer.from(sigB64, 'base64url'));
  } catch (e) { return { ok: false, reason: 'verify_error' }; }
  if (!sigOk) return { ok: false, reason: 'bad_signature' };

  if (payload.toolId !== expectedToolId) return { ok: false, reason: 'wrong_tool' };
  if (payload.hwid !== expectedHwid) return { ok: false, reason: 'wrong_machine' };
  if (Date.now() > payload.exp) return { ok: false, reason: 'expired' };
  return { ok: true, payload };
}

// ═══════════════════════════════════════════════════════════════════
// Saved key file — for "generic binary" mode (--prompt-key): key người dùng
// tự nhập được lưu lại, không cần nhập lại mỗi lần chạy.
// ═══════════════════════════════════════════════════════════════════
function keyPath(toolId) {
  const dir = path.join(os.homedir(), '.config', 'ravenhubz-license');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, `${toolId}.key`);
}
function saveKey(toolId, key) {
  try { fs.writeFileSync(keyPath(toolId), key, { mode: 0o600 }); } catch (e) {}
}
function loadSavedKey(toolId) {
  try { return fs.readFileSync(keyPath(toolId), 'utf8').trim(); } catch (e) { return null; }
}

// ═══════════════════════════════════════════════════════════════════
// TUI nhập key — bordered ANSI prompt, validate ngay với server, retry tối đa 3 lần.
// ═══════════════════════════════════════════════════════════════════
function askLine(rl, question) {
  return new Promise((resolve) => { rl.question(question, (answer) => resolve(answer.trim())); });
}

async function promptForKey(toolId, serverUrl, hwid, copyrightName, contact) {
  const MSG = reasonMessages(copyrightName, contact);
  const C = { reset: '\x1b[0m', mauve: '\x1b[35m', text: '\x1b[97m', dim: '\x1b[90m', red: '\x1b[91m', green: '\x1b[92m' };
  console.log(`\n${C.mauve}╭──────────────────────────────────────────────────╮${C.reset}`);
  console.log(`${C.mauve}│${C.reset}  🔑  ${C.text}Kích hoạt license cho "${toolId}"${C.reset}`);
  console.log(`${C.mauve}│${C.reset}  ${C.dim}Định dạng: RVHZ-XXXX-XXXX-XXXX-XXXX${C.reset}`);
  console.log(`${C.mauve}╰──────────────────────────────────────────────────╯${C.reset}\n`);

  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const input = await askLine(rl, `  License key (lần ${attempt}/3): `);
    if (!input) { console.log(`${C.red}  → Trống, thử lại.${C.reset}`); continue; }
    process.stdout.write('  Đang xác minh...');
    const result = await syncWithServer(serverUrl, toolId, input, hwid);
    if (result.valid) {
      console.log(`\r  ${C.green}✓ Key hợp lệ — đã lưu, lần sau không cần nhập lại.${C.reset}          `);
      saveKey(toolId, input);
      rl.close();
      return { key: input, result };
    }
    console.log(`\r  ${C.red}✗ ${MSG[result.reason] || 'Key không hợp lệ (' + result.reason + ').'}${C.reset}          `);
  }
  rl.close();
  console.error(`${C.red}\n  Đã thử 3 lần không thành công. Thoát.${C.reset}`);
  process.exit(1);
}


function postJSON(serverUrl, urlPath, body, timeoutMs = 6000) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(urlPath, serverUrl); } catch (e) { return resolve({ ok: false, error: 'bad_url' }); }
    const transport = u.protocol === 'https:' ? https : http;
    const data = Buffer.from(JSON.stringify(body));
    const req = transport.request(u, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': data.length },
      timeout: timeoutMs,
    }, (res) => {
      let chunks = '';
      res.on('data', c => chunks += c);
      res.on('end', () => {
        try { resolve({ ok: true, status: res.statusCode, body: JSON.parse(chunks) }); }
        catch (e) { resolve({ ok: false, error: 'bad_response' }); }
      });
    });
    req.on('error', () => resolve({ ok: false, error: 'network' }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout' }); });
    req.write(data);
    req.end();
  });
}

async function syncWithServer(serverUrl, toolId, licenseKey, hwid) {
  // try validate first (already-bound machine); fall back to activate (first run / fresh slot)
  let res = await postJSON(serverUrl, '/api/v1/validate', { licenseKey, hwid, toolId });
  if (res.ok && res.body && res.body.valid) return res.body;
  res = await postJSON(serverUrl, '/api/v1/activate', { licenseKey, hwid, toolId });
  if (res.ok && res.body) return res.body;
  return { valid: false, reason: 'unreachable' };
}

function reasonMessages(copyrightName, contact) {
  const contactLine = contact ? ` (${contact})` : '';
  return {
    revoked: `License đã bị thu hồi. Liên hệ ${copyrightName}${contactLine} để gia hạn.`,
    expired: `License đã hết hạn. Liên hệ ${copyrightName}${contactLine} để gia hạn.`,
    hwid_not_authorized: `License này đã gắn với máy khác. Liên hệ ${copyrightName}${contactLine} để reset HWID.`,
    max_activations_reached: 'License đã đạt giới hạn số máy kích hoạt.',
    key_not_found: 'License key không hợp lệ.',
    wrong_tool: 'License key không dùng được cho tool này.',
  };
}

/**
 * Call once at the top of your built tool.
 * @param {Object} opts
 * @param {string} opts.serverUrl   - e.g. 'https://license.yourdomain.com'
 * @param {string} opts.toolId      - matches toolId used when the key was created
 * @param {string} [opts.licenseKey] - the RVHZ-XXXX-... key (omit để hỏi qua TUI)
 * @param {string} opts.publicKeyPem - server's Ed25519 public key
 * @param {string} [opts.copyrightName='ravenhubz'] - tên hiện ở banner + watermark
 * @param {string} [opts.contact]    - thông tin liên hệ hiện kèm copyright (vd telegram)
 * @param {number} [opts.refreshIntervalMs=60000] - chu kỳ check lại với server (mặc định 1 phút — gần real-time)
 * @param {boolean} [opts.watermark=true] - có in watermark góc định kỳ không
 */
async function protect(opts) {
  const {
    serverUrl, toolId, publicKeyPem,
    copyrightName = 'ravenhubz', contact = '',
    refreshIntervalMs = 60000, watermark = true,
  } = opts;
  const MSG = reasonMessages(copyrightName, contact);
  printBanner(toolId, copyrightName, contact);
  const hwid = getHWID();

  // licenseKey có thể: (a) baked sẵn lúc build, (b) đã lưu từ lần nhập trước, (c) chưa có -> hỏi qua TUI
  let licenseKey = opts.licenseKey || loadSavedKey(toolId);
  let result;

  if (!licenseKey) {
    const prompted = await promptForKey(toolId, serverUrl, hwid, copyrightName, contact);
    licenseKey = prompted.key;
    result = prompted.result; // đã validate trong lúc nhập, khỏi gọi lại
  } else {
    // Security-first: ALWAYS try the server before letting the app proceed.
    result = await syncWithServer(serverUrl, toolId, licenseKey, hwid);
  }

  if (result.valid) {
    saveToken(toolId, result.token);
  } else if (result.reason === 'unreachable') {
    const cached = loadToken(toolId);
    const cachedCheck = cached ? verifyToken(cached, publicKeyPem, toolId, hwid) : { ok: false };
    if (!cachedCheck.ok) {
      console.error(`\x1b[91m[LICENSE] Không thể kết nối server license và không có cache hợp lệ. Vui lòng kiểm tra mạng.\x1b[0m`);
      process.exit(1);
    }
    console.warn(`\x1b[93m[LICENSE] Server không phản hồi — chạy offline bằng token đã lưu (còn hạn tới ${new Date(cachedCheck.payload.exp).toLocaleString()}).\x1b[0m`);
  } else {
    console.error(`\x1b[91m[LICENSE] ${MSG[result.reason] || 'License không hợp lệ (' + result.reason + ').'}\x1b[0m`);
    deleteToken(toolId);
    process.exit(1);
  }

  // Background refresh — gần real-time (mặc định 60s): revoke trên server sẽ cắt tool
  // trong vòng tối đa 1 chu kỳ, không cần đợi tool tự khởi động lại. Không block luồng chính.
  const doBackgroundSync = async () => {
    if (watermark) printWatermark(copyrightName);
    const result = await syncWithServer(serverUrl, toolId, licenseKey, hwid);
    if (result.valid) { saveToken(toolId, result.token); return; }
    if (result.reason === 'unreachable') return; // offline grace: keep using cached token
    // Server explicitly says no (revoked/expired/hwid mismatch) — cắt ngay lập tức.
    console.error(`\x1b[91m[LICENSE] ${MSG[result.reason] || 'License không còn hợp lệ.'}\x1b[0m`);
    deleteToken(toolId);
    process.exit(1);
  };
  const timer = setInterval(doBackgroundSync, refreshIntervalMs);
  timer.unref(); // không giữ process sống chỉ vì timer này — tool tự thoát tự nhiên vẫn hoạt động bình thường
}

module.exports = { protect, getHWID, verifyToken };
````

## File: .gitignore
````
node_modules/
*.local
.env.local
*.db
*.db-*
````

## File: crypto-keys.cjs
````javascript
// crypto-keys.cjs — Ed25519 keypair management cho free hosting (env-var based).
// Không lưu file. Private key và public key đều lưu trong env vars.
//
// Setup lần đầu:  node crypto-keys.cjs
//   → in ra 2 env vars cần set trên hosting platform
'use strict';
const crypto = require('crypto');

function _parsePem(pem) {
  // env vars trên Render/Railway lưu \n thật, hoặc literal '\n' - handle cả hai.
  return (pem || '').replace(/\\n/g, '\n');
}

function ensureKeys() {
  if (!process.env.PRIVATE_KEY_PEM || !process.env.PUBLIC_KEY_PEM) {
    console.error('\n❌ Thiếu PRIVATE_KEY_PEM và/hoặc PUBLIC_KEY_PEM trong env.\n');
    console.error('   Chạy: node crypto-keys.cjs   để sinh keypair mới.\n');
    process.exit(1);
  }
}

function getPrivateKey() {
  ensureKeys();
  return crypto.createPrivateKey(_parsePem(process.env.PRIVATE_KEY_PEM));
}

function getPublicKeyPem() {
  ensureKeys();
  return _parsePem(process.env.PUBLIC_KEY_PEM);
}

function signPayload(payloadObj) {
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(payloadB64), getPrivateKey());
  return `${payloadB64}.${sig.toString('base64url')}`;
}

// Chạy trực tiếp → sinh keypair, in env vars để copy vào hosting
if (require.main === module) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\n/g, '\\n');
  const pubPem  = publicKey.export({ type: 'spki', format: 'pem' }).replace(/\n/g, '\\n');
  console.log('\n✅ Keypair mới — copy 2 dòng dưới vào Environment Variables trên hosting:\n');
  console.log(`PRIVATE_KEY_PEM=${privPem}`);
  console.log(`PUBLIC_KEY_PEM=${pubPem}`);
  console.log('\n⚠️  Lưu PRIVATE_KEY_PEM ở chỗ an toàn riêng. Mất key = mọi token cũ không dùng được nữa.\n');
}

module.exports = { ensureKeys, getPrivateKey, getPublicKeyPem, signPayload };
````

## File: render.yaml
````yaml
services:
  - type: web
    name: ravenhubz-license-server
    runtime: node
    plan: free
    buildCommand: npm install
    startCommand: node server.cjs
    healthCheckPath: /api/v1/health
    envVars:
      - key: ADMIN_SECRET
        generateValue: true
      - key: TURSO_URL
        sync: false
      - key: TURSO_TOKEN
        sync: false
      - key: PRIVATE_KEY_PEM
        sync: false
      - key: PUBLIC_KEY_PEM
        sync: false
      - key: SELF_PING_URL
        sync: false
````

## File: admin-cli.cjs
````javascript
#!/usr/bin/env node
// admin-cli.cjs — Quản lý license key từ xa qua HTTP admin API.
// Dùng:
//   node admin-cli.cjs create --tool m2_tool --customer "Nguyen Van A" --max 1 --days 365
//   node admin-cli.cjs revoke --key RVHZ-XXXX-XXXX-XXXX-XXXX
//   node admin-cli.cjs unrevoke --key RVHZ-XXXX-XXXX-XXXX-XXXX
//   node admin-cli.cjs reset-hwid --key RVHZ-... --hwid abc123
//   node admin-cli.cjs list
//   node admin-cli.cjs activations --key RVHZ-...
//
// Env: LICENSE_SERVER_URL (default http://localhost:4170), ADMIN_SECRET (required)
'use strict';

const SERVER = process.env.LICENSE_SERVER_URL || 'http://localhost:4170';
const SECRET = process.env.ADMIN_SECRET;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
    else out._.push(a);
  }
  return out;
}

async function call(method, urlPath, body) {
  if (!SECRET) {
    console.error('❌ Set ADMIN_SECRET env var (same value as on the server) before using admin-cli.');
    process.exit(1);
  }
  const res = await fetch(SERVER + urlPath, {
    method,
    headers: { 'content-type': 'application/json', 'x-admin-secret': SECRET },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { console.error(`❌ HTTP ${res.status}:`, data); process.exit(1); }
  return data;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  switch (cmd) {
    case 'create': {
      const result = await call('POST', '/admin/keys', {
        customerName: args.customer || null,
        toolId: args.tool,
        maxActivations: args.max ? parseInt(args.max, 10) : 1,
        expiresInDays: args.days ? parseInt(args.days, 10) : null,
      });
      console.log('✅ Key created — LƯU NGAY, sẽ không hiện lại:');
      console.log('   ' + result.rawKey);
      console.log(`   tool=${result.toolId} maxActivations=${result.maxActivations} expiresAt=${result.expiresAt ? new Date(result.expiresAt).toISOString() : 'never'}`);
      break;
    }
    case 'revoke': {
      const r = await call('POST', '/admin/keys/revoke', { licenseKey: args.key });
      console.log(r.ok ? '✅ Revoked' : '❌ Key not found');
      break;
    }
    case 'unrevoke': {
      const r = await call('POST', '/admin/keys/unrevoke', { licenseKey: args.key });
      console.log(r.ok ? '✅ Unrevoked' : '❌ Key not found');
      break;
    }
    case 'reset-hwid': {
      const r = await call('POST', '/admin/keys/reset-hwid', { licenseKey: args.key, hwid: args.hwid });
      console.log(r.ok ? '✅ HWID slot freed' : '⚠️  No matching activation found');
      break;
    }
    case 'list': {
      const rows = await call('GET', '/admin/keys');
      console.table(rows.map(r => ({
        preview: '...' + r.key_preview, customer: r.customer_name, tool: r.tool_id,
        max: r.max_activations, status: r.status,
        expires: r.expires_at ? new Date(r.expires_at).toISOString().slice(0, 10) : 'never',
      })));
      break;
    }
    case 'activations': {
      const rows = await call('GET', `/admin/keys/${encodeURIComponent(args.key)}/activations`);
      console.table(rows.map(r => ({
        hwid: r.hwid,
        activated: new Date(r.activated_at).toISOString(),
        lastSeen: new Date(r.last_seen_at).toISOString(),
      })));
      break;
    }
    case 'notes': {
      const r = await call('POST', '/admin/keys/notes', { licenseKey: args.key, notes: args.text || '' });
      console.log(r.ok ? '✅ Notes updated' : '❌ Key not found');
      break;
    }
    case 'clean-all': {
      if (args.confirm !== 'DELETE_EVERYTHING') {
        console.error('❌ Thêm --confirm DELETE_EVERYTHING để xác nhận xoá TOÀN BỘ database (không thể hoàn tác).');
        process.exit(1);
      }
      await call('POST', '/admin/clean-all', { confirm: 'DELETE_EVERYTHING' });
      console.log('✅ Đã xoá toàn bộ keys + activations.');
      break;
    }
    default:
      console.log('Usage: node admin-cli.cjs <create|revoke|unrevoke|reset-hwid|notes|clean-all|list|activations> [--flags]');
      process.exit(cmd ? 1 : 0);
  }
}

main().catch(err => { console.error('💥', err.message); process.exit(1); });
````

## File: dashboard.html
````html
<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>ravenhubz License Dashboard</title>
<style>
  /* Catppuccin Mocha */
  :root {
    --base:#1e1e2e; --mantle:#181825; --crust:#11111b;
    --text:#cdd6f4; --subtext1:#bac2de; --subtext0:#a6adc8;
    --overlay1:#7f849c; --overlay0:#6c7086;
    --surface1:#45475a; --surface0:#313244;
    --blue:#89b4fa; --lavender:#b4befe; --sapphire:#74c7ec;
    --green:#a6e3a1; --yellow:#f9e2af; --peach:#fab387;
    --red:#f38ba8; --mauve:#cba6f7; --teal:#94e2d5;
  }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--base); color:var(--text); font-family: -apple-system, 'Segoe UI', Roboto, sans-serif; }
  header { padding: 18px 24px; background:var(--mantle); display:flex; justify-content:space-between; align-items:center; }
  header h1 { font-size: 15px; margin:0; font-weight:600; }
  header h1 span { color: var(--mauve); }
  .dot { display:inline-block; width:8px; height:8px; border-radius:50%; margin-right:6px; }
  .dot.on { background:var(--green); } .dot.off { background:var(--red); }
  main { max-width: 1080px; margin: 0 auto; padding: 24px; }
  .gate { max-width: 340px; margin: 90px auto; text-align:center; }
  .gate input { width:100%; padding:10px 12px; border-radius:8px; border:1px solid var(--surface1); background:var(--mantle); color:var(--text); margin-bottom:10px; }
  .gate button { width:100%; }
  .stats { display:grid; grid-template-columns: repeat(5,1fr); gap:10px; margin-bottom:20px; }
  .stat { background:var(--mantle); border-radius:10px; padding:12px 14px; }
  .stat .n { font-size:20px; font-weight:700; }
  .stat .l { font-size:11px; color:var(--overlay1); margin-top:2px; }
  .panel { background:var(--mantle); border-radius:10px; padding:16px; margin-bottom:16px; }
  .panel h2 { font-size:12px; margin:0 0 12px; color:var(--overlay1); font-weight:600; text-transform:uppercase; letter-spacing:.5px; }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  input, select { padding:8px 10px; border-radius:6px; border:1px solid var(--surface1); background:var(--base); color:var(--text); font-size:13px; }
  input::placeholder { color:var(--overlay0); }
  button { padding:8px 13px; border-radius:6px; border:none; background:var(--mauve); color:var(--crust); font-weight:600; cursor:pointer; font-size:13px; }
  button.secondary { background:var(--surface0); color:var(--text); }
  button.danger { background:var(--red); color:var(--crust); }
  button:hover { filter:brightness(1.1); }
  button:disabled { opacity:.4; cursor:default; filter:none; }
  table { width:100%; border-collapse: collapse; font-size:13px; }
  th { text-align:left; color:var(--overlay1); font-weight:500; padding:7px 8px; border-bottom:1px solid var(--surface0); font-size:11px; text-transform:uppercase; }
  td { padding:8px; border-bottom:1px solid var(--surface0); vertical-align:top; }
  .badge { padding:2px 7px; border-radius:99px; font-size:10px; font-weight:700; }
  .badge.active { background:#1d3a2a; color:var(--green); }
  .badge.revoked { background:#3a1d28; color:var(--red); }
  .muted { color:var(--overlay0); }
  .notes { color:var(--subtext0); font-size:12px; max-width:180px; cursor:pointer; }
  .notes:hover { color:var(--text); }
  .toast { position:fixed; bottom:18px; right:18px; background:var(--mantle); border:1px solid var(--surface1); padding:11px 15px; border-radius:8px; font-size:13px; opacity:0; transform:translateY(8px); transition:.25s; pointer-events:none; z-index:50; }
  .toast.show { opacity:1; transform:translateY(0); }
  .toast.err { border-color: var(--red); }
  .new-key-banner { background:#1d3a2a; border:1px solid var(--green); padding:12px; border-radius:8px; margin-top:12px; font-family: monospace; font-size:14px; word-break: break-all; }
  .icon-btn { background:var(--surface0); border:none; padding:4px 8px; font-size:11px; border-radius:5px; color:var(--text); cursor:pointer; }
  .icon-btn.danger { background:#3a1d28; color:var(--red); }
  .err-msg { color:var(--red); font-size:13px; margin-top:8px; }
  .danger-zone { border:1px solid #3a1d28; }
  .danger-zone h2 { color:var(--red); }
  .danger-zone p { font-size:12px; color:var(--subtext0); margin:0 0 10px; }
  .tabs { display:flex; gap:4px; margin-bottom:16px; border-bottom:1px solid var(--surface0); }
  .tab-btn { background:transparent; color:var(--overlay1); padding:9px 14px; border-radius:8px 8px 0 0; font-weight:600; }
  .tab-btn.active { background:var(--mantle); color:var(--text); }
  .tab-btn:hover { filter:none; color:var(--text); }
  .tabview { display:none; } .tabview.active { display:block; }
  .bulk-bar { display:none; background:var(--surface0); border-radius:8px; padding:8px 12px; margin-bottom:10px; align-items:center; gap:8px; }
  .bulk-bar.show { display:flex; }
  .bulk-bar .count { font-size:12px; color:var(--subtext0); margin-right:auto; }
  td.chk, th.chk { width:32px; }
  .audit-row { font-size:12px; padding:7px 0; border-bottom:1px solid var(--surface0); display:flex; gap:10px; }
  .audit-row .act { color:var(--mauve); font-weight:600; min-width:110px; }
  .audit-row .ts { color:var(--overlay0); min-width:140px; }
</style>
</head>
<body>
<div id="gate" class="gate" style="display:none">
  <h2>🔑 ravenhubz</h2>
  <input id="urlInput" placeholder="Server URL (https://xxx.onrender.com)">
  <input id="secretInput" type="password" placeholder="Admin Secret">
  <button onclick="doLogin()" style="width:100%">Đăng nhập</button>
  <div id="loginErr" class="err-msg"></div>
</div>
<div id="app" style="display:none">
  <header>
    <h1><span class="dot" id="statusDot"></span>ravenhubz <span>License</span></h1>
    <button class="secondary" onclick="logout()">Đăng xuất</button>
  </header>
  <main>
    <div class="stats" id="stats"></div>
    <div class="panel">
      <h2>Tạo key mới</h2>
      <div class="row">
        <input id="f_tool" placeholder="Tool ID" style="width:140px">
        <input id="f_customer" placeholder="Tên khách hàng" style="width:160px">
        <input id="f_max" type="number" min="1" value="1" style="width:60px" title="Số máy tối đa">
        <input id="f_days" type="number" min="1" placeholder="Số ngày (trống=vĩnh viễn)" style="width:170px">
        <input id="f_notes" placeholder="Ghi chú (vd: đã thanh toán qua MoMo)" style="flex:1; min-width:180px">
        <button onclick="createKey()">+ Tạo</button>
      </div>
      <div id="newKeyBox"></div>
    </div>
    <div class="tabs">
      <button class="tab-btn active" onclick="switchTab('keys')">Danh sách key</button>
      <button class="tab-btn" onclick="switchTab('trash')">🗑 Thùng rác</button>
      <button class="tab-btn" onclick="switchTab('audit')">📜 Nhật ký</button>
    </div>
    <div id="tab-keys" class="tabview active panel">
      <div class="row" style="justify-content:space-between; margin-bottom:10px">
        <h2 style="margin:0">Danh sách key</h2>
        <div class="row">
          <input id="search" placeholder="Lọc tool/khách hàng..." oninput="renderKeys()">
          <button class="secondary" onclick="loadAll()">↻</button>
        </div>
      </div>
      <div class="bulk-bar" id="bulkBarKeys">
        <span class="count" id="bulkCountKeys"></span>
        <button class="icon-btn danger" onclick="bulkAction('revoke')">Thu hồi đã chọn</button>
        <button class="icon-btn" onclick="bulkAction('unrevoke')">Kích hoạt lại</button>
        <button class="icon-btn danger" onclick="bulkAction('trash')">🗑 Chuyển vào thùng rác</button>
      </div>
      <table>
        <thead><tr>
          <th class="chk"><input type="checkbox" id="selectAllKeys" onchange="toggleSelectAll('keys', this.checked)"></th>
          <th>Key</th><th>Tool</th><th>Khách hàng</th><th>Ghi chú</th><th>Máy</th><th>Trạng thái</th><th>Hết hạn</th><th></th>
        </tr></thead>
        <tbody id="keysBody"></tbody>
      </table>
    </div>
    <div id="tab-trash" class="tabview panel">
      <div class="row" style="justify-content:space-between; margin-bottom:10px">
        <h2 style="margin:0">🗑 Thùng rác</h2>
        <button class="secondary" onclick="loadTrash()">↻</button>
      </div>
      <p class="muted" style="font-size:12px; margin-top:0">Key trong thùng rác vẫn còn trong database (chưa mất dữ liệu) nhưng ẩn khỏi danh sách chính. Khôi phục được, hoặc xoá vĩnh viễn.</p>
      <div class="bulk-bar" id="bulkBarTrash">
        <span class="count" id="bulkCountTrash"></span>
        <button class="icon-btn" onclick="bulkAction('restore')">♻ Khôi phục</button>
        <button class="icon-btn danger" onclick="deleteForever()">⚠ Xoá vĩnh viễn</button>
      </div>
      <table>
        <thead><tr>
          <th class="chk"><input type="checkbox" id="selectAllTrash" onchange="toggleSelectAll('trash', this.checked)"></th>
          <th>Key</th><th>Tool</th><th>Khách hàng</th><th>Đã xoá lúc</th>
        </tr></thead>
        <tbody id="trashBody"></tbody>
      </table>
    </div>
    <div id="tab-audit" class="tabview panel">
      <div class="row" style="justify-content:space-between; margin-bottom:10px">
        <h2 style="margin:0">📜 Nhật ký hành động admin</h2>
        <button class="secondary" onclick="loadAuditLog()">↻</button>
      </div>
      <div id="auditBody"></div>
    </div>
    <div class="panel danger-zone">
      <h2>⚠ Danger Zone</h2>
      <p>Xoá <b>toàn bộ</b> key + activations trong database (kể cả thùng rác). Không thể hoàn tác.
         Gõ chính xác <code>DELETE_EVERYTHING</code> để xác nhận.</p>
      <div class="row">
        <input id="cleanConfirm" placeholder="Gõ DELETE_EVERYTHING" style="flex:1">
        <button class="danger" onclick="cleanAll()">Xoá toàn bộ</button>
      </div>
    </div>
  </main>
</div>
<div id="toast" class="toast"></div>
<script>
let SERVER = localStorage.getItem('rvhz_server') || '';
let SECRET = sessionStorage.getItem('rvhz_secret') || '';
let allKeys = [];
let allTrash = [];
let selectedKeys = new Set();
let selectedTrash = new Set();
let idleTimer = null;
function toast(msg, isErr) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' err' : '');
  setTimeout(() => t.className = 'toast', 2500);
}
async function api(method, p, body) {
  const res = await fetch(SERVER + p, {
    method, headers: { 'content-type': 'application/json', 'x-admin-secret': SECRET },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.reason || ('HTTP ' + res.status));
  return data;
}
function doLogin() {
  SERVER = document.getElementById('urlInput').value.trim().replace(/\/$/, '');
  SECRET = document.getElementById('secretInput').value.trim();
  if (!SERVER || !SECRET) { document.getElementById('loginErr').textContent = 'Nhập đủ URL và Admin Secret'; return; }
  localStorage.setItem('rvhz_server', SERVER);
  sessionStorage.setItem('rvhz_secret', SECRET);
  boot();
}
function logout() { sessionStorage.removeItem('rvhz_secret'); location.reload(); }
// Tự đăng xuất sau 15 phút không thao tác — bảo mật cho phiên dashboard.
function resetIdleTimer() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { toast('Đã tự đăng xuất do không hoạt động', true); setTimeout(logout, 1500); }, 15 * 60000);
}
['click', 'keydown', 'mousemove'].forEach(ev => document.addEventListener(ev, () => { if (document.getElementById('app').style.display !== 'none') resetIdleTimer(); }));
async function boot() {
  try {
    await api('GET', '/admin/stats');
    document.getElementById('gate').style.display = 'none';
    document.getElementById('app').style.display = 'block';
    loadAll();
    checkHealth();
    resetIdleTimer();
  } catch (e) {
    document.getElementById('gate').style.display = 'block';
    document.getElementById('app').style.display = 'none';
    document.getElementById('loginErr').textContent = 'Không đăng nhập được: ' + e.message;
  }
}
async function checkHealth() {
  try { await fetch(SERVER + '/api/v1/health'); document.getElementById('statusDot').className = 'dot on'; }
  catch (e) { document.getElementById('statusDot').className = 'dot off'; }
}
function switchTab(name) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tabview').forEach(v => v.classList.remove('active'));
  event.target.classList.add('active');
  document.getElementById('tab-' + name).classList.add('active');
  if (name === 'trash') loadTrash();
  if (name === 'audit') loadAuditLog();
}
async function loadAll() {
  try {
    const [stats, keys] = await Promise.all([api('GET', '/admin/stats'), api('GET', '/admin/keys')]);
    renderStats(stats); allKeys = keys; selectedKeys.clear(); renderKeys();
  } catch (e) { toast('Lỗi tải dữ liệu: ' + e.message, true); }
}
function renderStats(s) {
  document.getElementById('stats').innerHTML = `
    <div class="stat"><div class="n">${s.totalKeys}</div><div class="l">Tổng key</div></div>
    <div class="stat"><div class="n" style="color:var(--green)">${s.activeKeys}</div><div class="l">Hoạt động</div></div>
    <div class="stat"><div class="n" style="color:var(--red)">${s.revokedKeys}</div><div class="l">Đã thu hồi</div></div>
    <div class="stat"><div class="n">${s.totalActivations}</div><div class="l">Kích hoạt máy</div></div>
    <div class="stat"><div class="n" style="color:var(--overlay1)">${s.trashedKeys||0}</div><div class="l">Trong thùng rác</div></div>`;
}
function escapeHtml(s) { return s.replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function renderKeys() {
  const q = (document.getElementById('search').value || '').toLowerCase();
  const filtered = allKeys.filter(k => (k.tool_id||'').toLowerCase().includes(q) || (k.customer_name||'').toLowerCase().includes(q));
  document.getElementById('keysBody').innerHTML = filtered.map(k => `
    <tr>
      <td class="chk"><input type="checkbox" ${selectedKeys.has(k.id)?'checked':''} onchange="toggleSelect('keys', ${k.id}, this.checked)"></td>
      <td>...${k.key_preview}</td>
      <td>${k.tool_id}</td>
      <td>${k.customer_name || '<span class="muted">—</span>'}</td>
      <td><span class="notes" onclick="editNotes('${k.key_preview}', this)" title="Bấm để sửa">${k.notes ? escapeHtml(k.notes) : '<span class="muted">+ thêm ghi chú</span>'}</span></td>
      <td>${k.activationCount}/${k.max_activations}</td>
      <td><span class="badge ${k.status}">${k.status === 'active' ? 'Active' : 'Revoked'}</span></td>
      <td class="muted">${k.expires_at ? new Date(Number(k.expires_at)).toLocaleDateString() : 'Vĩnh viễn'}</td>
      <td>${k.status === 'active'
          ? `<button class="icon-btn danger" onclick="revoke('${k.key_preview}')">Thu hồi</button>`
          : `<button class="icon-btn" onclick="unrevoke('${k.key_preview}')">Kích hoạt lại</button>`}</td>
    </tr>`).join('') || '<tr><td colspan="9" class="muted" style="text-align:center; padding:20px">Chưa có key nào</td></tr>';
  updateBulkBar('keys');
}
async function loadTrash() {
  try { allTrash = await api('GET', '/admin/keys/trash'); selectedTrash.clear(); renderTrash(); }
  catch (e) { toast('Lỗi tải thùng rác: ' + e.message, true); }
}
function renderTrash() {
  document.getElementById('trashBody').innerHTML = allTrash.map(k => `
    <tr>
      <td class="chk"><input type="checkbox" ${selectedTrash.has(k.id)?'checked':''} onchange="toggleSelect('trash', ${k.id}, this.checked)"></td>
      <td>...${k.key_preview}</td>
      <td>${k.tool_id}</td>
      <td>${k.customer_name || '<span class="muted">—</span>'}</td>
      <td class="muted">${new Date(Number(k.deleted_at)).toLocaleString()}</td>
    </tr>`).join('') || '<tr><td colspan="5" class="muted" style="text-align:center; padding:20px">Thùng rác trống</td></tr>';
  updateBulkBar('trash');
}
function toggleSelect(view, id, checked) {
  const set = view === 'keys' ? selectedKeys : selectedTrash;
  if (checked) set.add(id); else set.delete(id);
  updateBulkBar(view);
}
function toggleSelectAll(view, checked) {
  const set = view === 'keys' ? selectedKeys : selectedTrash;
  const list = view === 'keys' ? allKeys : allTrash;
  set.clear();
  if (checked) list.forEach(k => set.add(k.id));
  if (view === 'keys') renderKeys(); else renderTrash();
}
function updateBulkBar(view) {
  const set = view === 'keys' ? selectedKeys : selectedTrash;
  const bar = document.getElementById(view === 'keys' ? 'bulkBarKeys' : 'bulkBarTrash');
  const countEl = document.getElementById(view === 'keys' ? 'bulkCountKeys' : 'bulkCountTrash');
  bar.classList.toggle('show', set.size > 0);
  countEl.textContent = `Đã chọn ${set.size}`;
}
async function bulkAction(action) {
  const isTrashView = action === 'restore';
  const set = isTrashView ? selectedTrash : selectedKeys;
  if (!set.size) return;
  const labels = { revoke: 'thu hồi', unrevoke: 'kích hoạt lại', trash: 'chuyển vào thùng rác', restore: 'khôi phục' };
  if (!confirm(`${labels[action]} ${set.size} key đã chọn?`)) return;
  try {
    const r = await api('POST', '/admin/keys/bulk', { ids: [...set], action });
    toast(`Đã ${labels[action]} ${r.affected} key`);
    if (isTrashView) loadTrash(); else loadAll();
    if (action === 'trash') loadAll(); // cập nhật cả stats trashedKeys
  } catch (e) { toast('Lỗi: ' + e.message, true); }
}
async function deleteForever() {
  if (!selectedTrash.size) return;
  const sure = prompt(`Xoá VĨNH VIỄN ${selectedTrash.size} key — KHÔNG THỂ HOÀN TÁC. Gõ "DELETE" để xác nhận:`);
  if (sure !== 'DELETE') { if (sure !== null) toast('Phải gõ đúng "DELETE"', true); return; }
  try {
    const r = await api('POST', '/admin/keys/bulk', { ids: [...selectedTrash], action: 'delete-forever', confirm: 'DELETE' });
    toast(`Đã xoá vĩnh viễn ${r.affected} key`);
    loadTrash();
  } catch (e) { toast('Lỗi: ' + e.message, true); }
}
async function loadAuditLog() {
  try {
    const rows = await api('GET', '/admin/audit-log?limit=150');
    document.getElementById('auditBody').innerHTML = rows.map(r => `
      <div class="audit-row">
        <span class="ts">${new Date(r.ts).toLocaleString()}</span>
        <span class="act">${r.action}</span>
        <span class="muted">${r.target_preview ? '...' + r.target_preview + ' — ' : ''}${escapeHtml(r.detail || '')}</span>
      </div>`).join('') || '<p class="muted">Chưa có hành động nào được ghi nhận.</p>';
  } catch (e) { toast('Lỗi tải nhật ký: ' + e.message, true); }
}
async function editNotes(preview, el) {
  const current = el.textContent.startsWith('+') ? '' : el.textContent;
  const full = prompt(`Nhập đầy đủ key kết thúc "...${preview}" để xác nhận sửa ghi chú:`);
  if (!full) return;
  const notes = prompt('Ghi chú mới:', current);
  if (notes === null) return;
  try { await api('POST', '/admin/keys/notes', { licenseKey: full.trim(), notes }); toast('Đã cập nhật ghi chú'); loadAll(); }
  catch (e) { toast('Lỗi: ' + e.message, true); }
}
async function revoke(preview) {
  const full = prompt(`Nhập đầy đủ key kết thúc "...${preview}" để xác nhận thu hồi:`);
  if (!full) return;
  try { await api('POST', '/admin/keys/revoke', { licenseKey: full.trim() }); toast('Đã thu hồi'); loadAll(); }
  catch (e) { toast('Lỗi: ' + e.message, true); }
}
async function unrevoke(preview) {
  const full = prompt(`Nhập đầy đủ key kết thúc "...${preview}" để kích hoạt lại:`);
  if (!full) return;
  try { await api('POST', '/admin/keys/unrevoke', { licenseKey: full.trim() }); toast('Đã kích hoạt lại'); loadAll(); }
  catch (e) { toast('Lỗi: ' + e.message, true); }
}
async function createKey() {
  const toolId = document.getElementById('f_tool').value.trim();
  if (!toolId) { toast('Nhập Tool ID', true); return; }
  const customerName = document.getElementById('f_customer').value.trim();
  const maxActivations = parseInt(document.getElementById('f_max').value || '1', 10);
  const daysVal = document.getElementById('f_days').value.trim();
  const expiresInDays = daysVal ? parseInt(daysVal, 10) : null;
  const notes = document.getElementById('f_notes').value.trim();
  try {
    const result = await api('POST', '/admin/keys', { toolId, customerName, maxActivations, expiresInDays });
    if (notes) await api('POST', '/admin/keys/notes', { licenseKey: result.rawKey, notes });
    document.getElementById('newKeyBox').innerHTML = `
      <div class="new-key-banner">✅ ${result.rawKey}
        <button class="icon-btn" style="float:right" onclick="navigator.clipboard.writeText('${result.rawKey}'); toast('Đã copy')">Copy</button>
        <div class="muted" style="font-family:-apple-system,sans-serif; font-size:11px; margin-top:6px">Lưu ngay — không hiện lại lần nữa.</div>
      </div>`;
    document.getElementById('f_customer').value = '';
    document.getElementById('f_days').value = '';
    document.getElementById('f_notes').value = '';
    loadAll();
  } catch (e) { toast('Lỗi tạo key: ' + e.message, true); }
}
async function cleanAll() {
  const v = document.getElementById('cleanConfirm').value.trim();
  if (v !== 'DELETE_EVERYTHING') { toast('Gõ đúng "DELETE_EVERYTHING" để xác nhận', true); return; }
  if (!confirm('Chắc chắn xoá TOÀN BỘ key + activations? Không thể hoàn tác.')) return;
  try { await api('POST', '/admin/clean-all', { confirm: 'DELETE_EVERYTHING' }); toast('Đã xoá toàn bộ database'); document.getElementById('cleanConfirm').value=''; loadAll(); }
  catch (e) { toast('Lỗi: ' + e.message, true); }
}
const urlInputEl = document.getElementById('urlInput');
if (SERVER) urlInputEl.value = SERVER;
if (SERVER && SECRET) boot(); else document.getElementById('gate').style.display = 'block';
</script>
</body>
</html>
````

## File: package.json
````json
{
  "name": "ravenhubz-license-server",
  "version": "2.0.0",
  "description": "ravenhubz license server — Render/Railway ready, Turso DB, web dashboard",
  "main": "server.cjs",
  "scripts": {
    "start": "node server.cjs",
    "genkeys": "node crypto-keys.cjs",
    "cli": "node admin-cli.cjs"
  },
  "engines": { "node": "22.x" },
  "dependencies": {
    "@libsql/client": "^0.14.0",
    "express": "^4.19.2"
  }
}
````

## File: README.md
````markdown
# ravenhubz License System

Hệ thống license key cho tool Node.js: gắn HWID, thu hồi từng key từ xa (gần real-time),
token ký Ed25519 (client tự xác minh offline), web dashboard quản lý toàn bộ vòng đời key
(tạo/thu hồi/thùng rác/audit log), và tool đóng gói tool của bạn thành binary có nhúng
license check + TUI nhập key + minify + obfuscate.

Chạy 100% miễn phí — không thẻ tín dụng, không KYC (xem phần "Free hosting" bên dưới).

```
.gitignore
render.yaml              ← Render Blueprint (1-click deploy)
server/                  ← license server, deploy lên Render — copy nội dung ra ROOT repo
  server.cjs               API + dashboard route + audit log + brute-force lockout + self-ping
  db.cjs                   Turso/libsql layer + bulk ops + trash (soft-delete)
  crypto-keys.cjs          Ed25519 keypair, env-var based
  admin-cli.cjs            CLI: create/revoke/unrevoke/reset-hwid/notes/clean-all/list
  dashboard.html           Web điều khiển — Catppuccin Mocha, full KEYMANAGE
  package.json
  .env.example
client/
  license-client.cjs      Bản gốc — CHỈ để tham khảo/chỉnh sửa. build-protected.cjs đã
                           nhúng sẵn nội dung này, không cần copy tay nữa.
build-tool/
  build-protected.cjs     CHỈ 1 FILE — tự chứa license-client.cjs (base64), không phụ
                           thuộc file ngoài. Chạy ở máy bạn để đóng gói tool cho khách.
  package.json             devDeps: esbuild, javascript-obfuscator, @yao-pkg/pkg
```

> ⚠️ Nếu bạn chỉnh sửa logic trong `client/license-client.cjs`, phải **build lại**
> `build-protected.cjs` để nhúng bản mới (script generate nằm trong lịch sử trò chuyện —
> hỏi lại nếu cần). Tự sửa tay base64 trong `build-protected.cjs` sẽ hỏng file.

---

## Phần 1 — Deploy License Server (free, không thẻ)

### Bước 1: Tạo database Turso

```bash
curl -sSfL https://get.tur.so/install.sh | bash
turso auth signup
turso db create rvhz-license
turso db show rvhz-license --url        # → TURSO_URL
turso db tokens create rvhz-license     # → TURSO_TOKEN
```

⚠️ Copy **toàn bộ** token (1 dòng dài bắt đầu `eyJ...`), dán bằng clipboard — không gõ tay.
Dán sai token là nguyên nhân lỗi `HTTP 401` phổ biến nhất khi server khởi động.

### Bước 2: Sinh Ed25519 keypair

```bash
cd server && npm install
node crypto-keys.cjs
```
Copy `PRIVATE_KEY_PEM` và `PUBLIC_KEY_PEM` in ra — dùng ở bước 3.
⚠️ Lưu `PRIVATE_KEY_PEM` riêng, chỗ an toàn. Mất là mất, không phục hồi được.

### Bước 3: Push lên GitHub

Cấu trúc repo phải **khớp với `render.yaml`** (không dùng `rootDir`) — nghĩa là nội dung
**bên trong** thư mục `server/` (server.cjs, db.cjs, package.json...) phải nằm thẳng ở
**root repo**, không bọc trong thư mục con `server/`.

Đảm bảo có file `.gitignore` (gửi kèm) **trước khi** `git add` lần đầu — tránh dính
`node_modules/` vào repo (nguyên nhân lỗi `npm error Cannot read properties of null
(reading 'matches')` từng gặp).

### Bước 4: Deploy lên Render

1. Render → **New +** → **Blueprint** → chọn repo.
2. Vào **Environment**, điền: `TURSO_URL`, `TURSO_TOKEN`, `PRIVATE_KEY_PEM`, `PUBLIC_KEY_PEM`.
   `ADMIN_SECRET` Render tự sinh — copy lại để dùng dashboard/CLI.
3. Có URL thật rồi, thêm `SELF_PING_URL=https://<your-app>.onrender.com/api/v1/health`
   (mặc định tự ping mỗi **5 phút**, chỉnh bằng `SELF_PING_INTERVAL_MS` nếu muốn).
4. **Manual Deploy**.

### Troubleshooting — các lỗi đã gặp thật và cách fix

| Log lỗi | Nguyên nhân | Fix |
|---|---|---|
| `Root directory "server" does not exist` | `render.yaml` có `rootDir: server` nhưng repo không có thư mục con đó | Bỏ dòng `rootDir` (bản gửi đã bỏ sẵn) |
| `npm error Cannot read properties of null (reading 'matches')` | Cache build hỏng, hoặc `node_modules/` (tạo bởi pnpm) bị commit nhầm | Render → Manual Deploy → **Clear build cache & deploy**. Nếu vẫn lỗi: `git rm -r --cached node_modules`, thêm `.gitignore` |
| `LibsqlError: SERVER_ERROR: ... HTTP status 401` khi start | `TURSO_TOKEN` sai/thiếu/dán lỗi | Tạo token mới, dán lại cẩn thận. Server sẽ tự báo rõ nguyên nhân thay vì stack trace dài |
| `Cannot find module 'express'` dù build log show đúng | `package.json` ở root repo bị nhầm thành bản của `build-tool` (devDeps esbuild/obfuscator/pkg thay vì express/@libsql) | Kiểm tra `package.json` ở root đúng là bản server (có `express`, `@libsql/client`, KHÔNG có `esbuild`/`pkg`) |

---

## Phần 2 — Web Dashboard (điều khiển toàn bộ, không cần CLI)

```
https://<your-app>.onrender.com/admin/dashboard
```
Đăng nhập bằng Server URL + Admin Secret (lưu `sessionStorage`, **tự đăng xuất sau 15 phút
không thao tác**).

**Tab "Danh sách key"**
- Tạo key mới (tool, khách hàng, số máy tối đa, hạn dùng, ghi chú)
- Sửa ghi chú trực tiếp (bấm vào ô ghi chú)
- ✅ Chọn nhiều (checkbox) → thu hồi / kích hoạt lại / chuyển vào thùng rác hàng loạt
- Thu hồi/kích hoạt lại 1 key lẻ vẫn cần nhập lại key đầy đủ (xác nhận — server chỉ lưu hash)

**Tab "🗑 Thùng rác"** — key bị "xoá mềm" (vẫn còn dữ liệu, ẩn khỏi danh sách chính)
- Khôi phục (chọn nhiều) hoặc **xoá vĩnh viễn** (gõ `DELETE` xác nhận — KHÔNG hoàn tác được)

**Tab "📜 Nhật ký"** — audit log mọi hành động admin (tạo/thu hồi/bulk/clean-all...), kèm
thời gian + IP, không thể chỉnh sửa qua dashboard (chỉ đọc).

**Danger Zone** — xoá toàn bộ database (key + activations, không xoá audit log), gõ
`DELETE_EVERYTHING` để xác nhận.

CLI vẫn dùng song song nếu thích scripting:
```bash
export ADMIN_SECRET=...
export LICENSE_SERVER_URL=https://your-app.onrender.com
node server/admin-cli.cjs create --tool m2_tool --customer "A" --max 1 --days 365
node server/admin-cli.cjs notes --key RVHZ-... --text "Đã thanh toán MoMo"
node server/admin-cli.cjs clean-all --confirm DELETE_EVERYTHING
```

### Bảo mật server (nâng cấp)

- **Brute-force lockout**: sai `ADMIN_SECRET` 10 lần trong 10 phút → khoá IP đó 15 phút (429).
- **Security headers**: `X-Frame-Options`, `X-Content-Type-Options`, `Strict-Transport-Security`.
- **HTTPS redirect** tự động (bỏ qua khi chạy local).
- **Audit log** không thể xoá qua dashboard, sống sót qua cả "Xoá toàn bộ".
- Token client ký **Ed25519** — không có cách nào giả mạo nếu không có `PRIVATE_KEY_PEM`.

---

## Phần 3 — Đóng gói tool thành binary (license + TUI + minify + obfuscate)

```bash
cd build-tool
npm install   # esbuild, javascript-obfuscator, @yao-pkg/pkg
```

### Chế độ A — Bake 1 key sẵn cho 1 khách cụ thể

```bash
node build-protected.cjs \
  --input tool.cjs --output mytool \
  --server https://your-app.onrender.com --tool m2_tool --key RVHZ-XXXX-XXXX-XXXX-XXXX \
  --copyright "@nggkhaiz" --contact "t.me/yourhandle" \
  --minify --obfuscate high --check-interval 60 \
  --pkg linux,win,macos --outdir ./dist
```
→ Binary này chỉ chạy với đúng key đã bake sẵn. Mỗi khách 1 bản build riêng.

### Chế độ B — Binary generic, khách tự nhập key qua TUI (khuyên dùng)

```bash
node build-protected.cjs \
  --input tool.cjs --output mytool \
  --server https://your-app.onrender.com --tool m2_tool --prompt-key \
  --copyright "@nggkhaiz" --contact "t.me/yourhandle" \
  --minify --obfuscate high --pkg linux,win,macos --outdir ./dist
```
→ **Build 1 lần, gửi cho bao nhiêu khách cũng được.** Lần chạy đầu, tool hiện khung TUI
hỏi key (tối đa 3 lần thử, validate trực tiếp với server), sau đó tự lưu lại — lần sau
không hỏi nữa.

### Tham số đầy đủ

| Flag | Bắt buộc? | Mô tả |
|---|---|---|
| `--input` | ✅ | File `.cjs` nguồn |
| `--output` | ✅ | Tên file output (không có đuôi) |
| `--server` | ✅ | URL license server |
| `--tool` | ✅ | Tool ID — phải khớp lúc tạo key |
| `--key` hoặc `--prompt-key` | ✅ (1 trong 2) | Bake key sẵn / hoặc hỏi qua TUI |
| `--copyright` | — | Tên hiện ở banner + watermark (mặc định `ravenhubz`) |
| `--contact` | — | Thông tin liên hệ kèm theo (Telegram, email...) |
| `--check-interval` | — | Giây giữa các lần check lại server (mặc định **60** — gần real-time) |
| `--minify` | — | esbuild minify |
| `--obfuscate low\|medium\|high` | — | Mức obfuscate cấu trúc code (không anti-debug) |
| `--pkg linux,win,macos` | — | Đóng binary cho các nền tảng này |
| `--outdir` | — | Thư mục output (mặc định `./dist`) |

⚠️ Lần build binary đầu tiên, `pkg` tự tải base Node.js binary (~50-80MB/platform) từ
GitHub releases — cần mạng bình thường. Lần sau dùng cache, nhanh hơn nhiều.

### Hành vi license trong tool đã build (đã test thật)

- **Mỗi lần khởi động** đều hỏi server trước (security-first) — chỉ dùng cache khi server
  thật sự không kết nối được (offline grace).
- **Check lại định kỳ** trong lúc chạy (mặc định 60s) — revoke trên server sẽ cắt tool
  đang chạy trong vòng tối đa 1 chu kỳ, không cần đợi khởi động lại.
- **Watermark** `© <copyright>` tự in lại mỗi chu kỳ check (qua stderr, không phá luồng
  output chính của tool).
- TUI nhập key: sai tối đa 3 lần thì thoát; đúng thì lưu lại (`~/.config/ravenhubz-license/`).
- Không có anti-debug / anti-hook / self-defending — license không hợp lệ thì thoát rõ
  ràng (`process.exit(1)`), không can thiệp tiến trình khác trên máy người dùng.

### Quy trình cho mỗi khách hàng mới

1. Tạo key qua dashboard hoặc CLI (gắn `customerName` + ghi chú để dễ tra cứu sau này).
2. Chế độ A: build riêng 1 bản với `--key`. Chế độ B (khuyên dùng): build 1 lần với
   `--prompt-key`, gửi cùng 1 file cho mọi khách, mỗi người tự nhập key của họ.
3. Gửi binary cho khách (mình không upload hộ lên host ngoài được — bạn tự tải file
   `.exe`/binary về máy rồi tự đưa lên đâu tùy bạn, vd GitHub Releases).

### Giới hạn cần biết thật

- **Không có obfuscation nào "100% không decode được"** — đây là giới hạn vật lý của
  phần mềm chạy phía client (trusted client problem), không riêng gì tool này. Lớp bảo vệ
  thật nằm ở license server (revoke + HWID), không phải độ khó đọc của code.
- Build binary (`--pkg`) chạy ở máy bạn, không chạy được trên Render free tier (không đủ
  RAM/đĩa, filesystem bị xoá mỗi lần restart) — đây là lý do `build-tool/` tách riêng khỏi
  `server/`, không tích hợp lên web được.

---

## Free hosting — đã xác minh không thẻ, không KYC (06/2026)

| | Thẻ tín dụng? | KYC? | Free tier còn? |
|---|---|---|---|
| **Render** (web service) | ❌ Không | ❌ Không | ✅ 750h/tháng |
| **Turso** (database) | ❌ Không | ❌ Không | ✅ 9GB, 500 DB |

⚠️ Hiếm gặp: 1 số tài khoản Render bị hệ thống chống gian lận đòi thẻ dù free tier — nếu
gặp, thử đăng ký bằng GitHub OAuth thay vì email.

❌ Đã loại Railway (chỉ còn $5 credit dùng 1 lần) và Fly.io (không còn free tier cho tài
khoản mới) khỏi danh sách.

## Giới hạn hosting cần biết

- Render free: ngủ sau 15 phút không traffic, cold start 30-60s. Self-ping (mặc định 5
  phút) giảm tần suất ngủ nhưng không loại bỏ hoàn toàn.
- Turso free: 9GB, 500 DB, 1 tỷ row reads/tháng — dư dùng cho quy mô vài trăm key.
````

## File: SAVE.md
````markdown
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
````

## File: db.cjs
````javascript
// db.cjs — Async database layer dùng @libsql/client (Turso / local file đều được).
// Env vars:
//   TURSO_URL   = libsql://xxx.turso.io (production) | file:./dev.db (local dev)
//   TURSO_TOKEN = <turso auth token>   (chỉ cần cho libsql://, không cần cho file:)
'use strict';
const crypto = require('crypto');
const { createClient } = require('@libsql/client');

let _db = null;
function getDb() {
  if (_db) return _db;
  const url = process.env.TURSO_URL;
  const token = process.env.TURSO_TOKEN;
  if (!url) {
    console.error('❌ TURSO_URL chưa được set trong env vars.');
    process.exit(1);
  }
  if (url.startsWith('libsql://') && !token) {
    console.error('❌ TURSO_TOKEN chưa được set (bắt buộc với libsql://, không bắt buộc với file:).');
    console.error('   Chạy: turso db tokens create <tên-db>   để lấy token, rồi điền vào Render → Environment.');
    process.exit(1);
  }
  _db = createClient({ url, authToken: token || '' });
  return _db;
}

async function initDb() {
  const db = getDb();
  await db.executeMultiple(`
    CREATE TABLE IF NOT EXISTS keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_hash TEXT UNIQUE NOT NULL,
      key_preview TEXT NOT NULL,
      customer_name TEXT,
      tool_id TEXT NOT NULL,
      max_activations INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      reset_count INTEGER NOT NULL DEFAULT 0,
      reset_window_start INTEGER,
      notes TEXT
    );
    CREATE TABLE IF NOT EXISTS activations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_id INTEGER NOT NULL REFERENCES keys(id),
      hwid TEXT NOT NULL,
      activated_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      UNIQUE(key_id, hwid)
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      action TEXT NOT NULL,
      target_preview TEXT,
      detail TEXT,
      ip TEXT
    );
  `);
  // Migration: thêm cột notes / deleted_at nếu DB được tạo từ bản cũ chưa có.
  try { await db.execute('ALTER TABLE keys ADD COLUMN notes TEXT'); } catch (e) { /* đã tồn tại, bỏ qua */ }
  try { await db.execute('ALTER TABLE keys ADD COLUMN deleted_at INTEGER'); } catch (e) { /* đã tồn tại, bỏ qua */ }
}

async function logAudit(action, targetPreview, detail, ip) {
  await getDb().execute({
    sql: 'INSERT INTO audit_log (ts, action, target_preview, detail, ip) VALUES (?, ?, ?, ?, ?)',
    args: [Date.now(), action, targetPreview || null, detail || null, ip || null],
  });
}

async function getAuditLog(limit = 100) {
  const res = await getDb().execute({ sql: 'SELECT * FROM audit_log ORDER BY ts DESC LIMIT ?', args: [limit] });
  return res.rows;
}

function hashKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

// Format: RVHZ-XXXX-XXXX-XXXX-XXXX, ký tự rõ ràng (bỏ 0/O, 1/I)
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateRawKey() {
  const groups = [];
  for (let g = 0; g < 4; g++) {
    const bytes = crypto.randomBytes(4);
    groups.push(Array.from({ length: 4 }, (_, i) => ALPHA[bytes[i] % ALPHA.length]).join(''));
  }
  return `RVHZ-${groups.join('-')}`;
}

async function createKey({ customerName, toolId, maxActivations = 1, expiresInDays = null }) {
  const rawKey = generateRawKey();
  const keyHash = hashKey(rawKey);
  const keyPreview = rawKey.slice(-4); // 4 ký tự cuối để nhận diện, không đủ để dùng
  const now = Date.now();
  const expiresAt = expiresInDays ? now + expiresInDays * 86400000 : null;
  await getDb().execute({
    sql: `INSERT INTO keys (key_hash, key_preview, customer_name, tool_id, max_activations, status, created_at, expires_at)
          VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    args: [keyHash, keyPreview, customerName || null, toolId, maxActivations, now, expiresAt],
  });
  return { rawKey, keyPreview, toolId, maxActivations, expiresAt };
}

async function findKeyByRaw(rawKey) {
  const res = await getDb().execute({ sql: 'SELECT * FROM keys WHERE key_hash = ?', args: [hashKey(rawKey)] });
  return res.rows[0] || null;
}

async function getActivations(keyId) {
  const res = await getDb().execute({ sql: 'SELECT * FROM activations WHERE key_id = ? ORDER BY activated_at ASC', args: [keyId] });
  return res.rows;
}

async function recordActivation(keyId, hwid) {
  const now = Date.now();
  // INSERT OR REPLACE: upsert — cập nhật last_seen_at nếu đã tồn tại
  await getDb().execute({
    sql: `INSERT INTO activations (key_id, hwid, activated_at, last_seen_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(key_id, hwid) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
    args: [keyId, hwid, now, now],
  });
}

async function removeActivation(keyId, hwid) {
  const res = await getDb().execute({ sql: 'DELETE FROM activations WHERE key_id = ? AND hwid = ?', args: [keyId, hwid] });
  return res.rowsAffected > 0;
}

async function setStatus(rawKey, status) {
  const res = await getDb().execute({ sql: 'UPDATE keys SET status = ? WHERE key_hash = ?', args: [status, hashKey(rawKey)] });
  return res.rowsAffected > 0;
}

async function listKeys() {
  const res = await getDb().execute(
    "SELECT id, key_preview, customer_name, tool_id, max_activations, status, created_at, expires_at, notes FROM keys WHERE deleted_at IS NULL ORDER BY created_at DESC"
  );
  return res.rows;
}

async function listTrash() {
  const res = await getDb().execute(
    "SELECT id, key_preview, customer_name, tool_id, max_activations, status, created_at, expires_at, notes, deleted_at FROM keys WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"
  );
  return res.rows;
}

function idPlaceholders(ids) { return ids.map(() => '?').join(','); }

async function bulkSetStatusByIds(ids, status) {
  if (!ids.length) return 0;
  const res = await getDb().execute({
    sql: `UPDATE keys SET status = ? WHERE id IN (${idPlaceholders(ids)})`,
    args: [status, ...ids],
  });
  return res.rowsAffected;
}

async function bulkTrashByIds(ids) {
  if (!ids.length) return 0;
  const res = await getDb().execute({
    sql: `UPDATE keys SET deleted_at = ? WHERE id IN (${idPlaceholders(ids)})`,
    args: [Date.now(), ...ids],
  });
  return res.rowsAffected;
}

async function bulkRestoreByIds(ids) {
  if (!ids.length) return 0;
  const res = await getDb().execute({
    sql: `UPDATE keys SET deleted_at = NULL WHERE id IN (${idPlaceholders(ids)})`,
    args: ids,
  });
  return res.rowsAffected;
}

async function bulkDeleteForeverByIds(ids) {
  if (!ids.length) return 0;
  const ph = idPlaceholders(ids);
  await getDb().execute({ sql: `DELETE FROM activations WHERE key_id IN (${ph})`, args: ids });
  const res = await getDb().execute({ sql: `DELETE FROM keys WHERE id IN (${ph})`, args: ids });
  return res.rowsAffected;
}

async function incrementResetCount(keyId) {
  const ONE_MONTH = 30 * 86400000;
  const res = await getDb().execute({ sql: 'SELECT reset_count, reset_window_start FROM keys WHERE id = ?', args: [keyId] });
  let { reset_count, reset_window_start } = res.rows[0];
  const now = Date.now();
  if (!reset_window_start || now - reset_window_start > ONE_MONTH) {
    reset_count = 0; reset_window_start = now;
  }
  reset_count = (Number(reset_count) || 0) + 1;
  await getDb().execute({ sql: 'UPDATE keys SET reset_count = ?, reset_window_start = ? WHERE id = ?', args: [reset_count, reset_window_start, keyId] });
  return reset_count;
}

// Auto-cleanup: xoá activation của key đã hết hạn / bị revoke (để DB không phình)
async function cleanupExpiredActivations() {
  const now = Date.now();
  const res = await getDb().execute({
    sql: `DELETE FROM activations WHERE key_id IN (
            SELECT id FROM keys WHERE status = 'revoked' OR (expires_at IS NOT NULL AND expires_at < ?)
          )`,
    args: [now],
  });
  return res.rowsAffected;
}

// Stats tổng hợp cho dashboard
async function getStats() {
  const [total, active, revoked, acts, trashed] = await Promise.all([
    getDb().execute("SELECT COUNT(*) as c FROM keys WHERE deleted_at IS NULL"),
    getDb().execute("SELECT COUNT(*) as c FROM keys WHERE status = 'active' AND deleted_at IS NULL"),
    getDb().execute("SELECT COUNT(*) as c FROM keys WHERE status = 'revoked' AND deleted_at IS NULL"),
    getDb().execute('SELECT COUNT(*) as c FROM activations'),
    getDb().execute("SELECT COUNT(*) as c FROM keys WHERE deleted_at IS NOT NULL"),
  ]);
  return {
    totalKeys: Number(total.rows[0].c),
    activeKeys: Number(active.rows[0].c),
    revokedKeys: Number(revoked.rows[0].c),
    totalActivations: Number(acts.rows[0].c),
    trashedKeys: Number(trashed.rows[0].c),
  };
}

async function updateNotes(rawKey, notes) {
  const res = await getDb().execute({ sql: 'UPDATE keys SET notes = ? WHERE key_hash = ?', args: [notes, hashKey(rawKey)] });
  return res.rowsAffected > 0;
}

// XOÁ TOÀN BỘ — keys + activations. Không thể hoàn tác. Dùng cho nút "Clean All" trên dashboard.
async function cleanAll() {
  await getDb().executeMultiple('DELETE FROM activations; DELETE FROM keys;');
}

module.exports = {
  initDb, hashKey, createKey, findKeyByRaw, getActivations,
  recordActivation, removeActivation, setStatus, listKeys, listTrash,
  incrementResetCount, cleanupExpiredActivations, getStats,
  updateNotes, cleanAll, logAudit, getAuditLog,
  bulkSetStatusByIds, bulkTrashByIds, bulkRestoreByIds, bulkDeleteForeverByIds,
};
````

## File: server.cjs
````javascript
// server.cjs — ravenhubz License Server v2
// Tối ưu cho Render / Railway / bất kỳ free Node.js hosting nào + Turso DB
'use strict';
const express = require('express');
const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');
const db      = require('./db.cjs');
const { signPayload, getPublicKeyPem, ensureKeys } = require('./crypto-keys.cjs');

const PORT              = process.env.PORT || 4170;
const OFFLINE_GRACE_H   = parseInt(process.env.OFFLINE_GRACE_HOURS || '72', 10);
const SELF_RESET_LIMIT  = parseInt(process.env.SELF_RESET_LIMIT    || '2',  10);
const CLEANUP_INTERVAL  = parseInt(process.env.CLEANUP_INTERVAL_MS || String(6 * 3600000), 10); // 6h default
const SELF_PING_URL      = process.env.SELF_PING_URL || ''; // vd: https://myapp.onrender.com/api/v1/health
const SELF_PING_INTERVAL = parseInt(process.env.SELF_PING_INTERVAL_MS || String(5 * 60000), 10); // 5 phút mặc định

// ── Admin secret ────────────────────────────────────────────────
const ADMIN_SECRET = (() => {
  if (process.env.ADMIN_SECRET) return process.env.ADMIN_SECRET;
  const f = path.join(__dirname, 'admin-secret.local');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  const s = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(f, s, { mode: 0o600 });
  console.warn('\n⚠️  ADMIN_SECRET chưa được set — đã tạo tự động, lưu vào admin-secret.local');
  console.warn('⚠️  Trên hosting THẬT: set ADMIN_SECRET env var thay vì dùng file này.\n');
  return s;
})();

// ── Auth middleware + brute-force lockout ─────────────────────────
const ADMIN_FAIL_LIMIT = 10;          // số lần sai tối đa trong window trước khi khoá
const ADMIN_FAIL_WINDOW_MS = 600000;  // 10 phút
const ADMIN_LOCKOUT_MS = 900000;      // khoá 15 phút
const adminFailures = new Map(); // ip -> { count, windowStart, lockUntil }

function requireAdmin(req, res, next) {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const f = adminFailures.get(ip);

  if (f && f.lockUntil && now < f.lockUntil) {
    return res.status(429).json({ error: 'locked_out', retryAfterMs: f.lockUntil - now });
  }

  const got = req.get('x-admin-secret') || '';
  const ok = got.length === ADMIN_SECRET.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(ADMIN_SECRET));

  if (!ok) {
    const rec = (f && now - f.windowStart < ADMIN_FAIL_WINDOW_MS) ? f : { count: 0, windowStart: now, lockUntil: 0 };
    rec.count += 1;
    if (rec.count >= ADMIN_FAIL_LIMIT) rec.lockUntil = now + ADMIN_LOCKOUT_MS;
    adminFailures.set(ip, rec);
    return res.status(401).json({ error: 'unauthorized' });
  }
  adminFailures.delete(ip); // thành công -> xoá lịch sử sai
  next();
}

// ── Security headers ───────────────────────────────────────────────
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.secure || req.get('x-forwarded-proto') === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

// ── HTTPS redirect (production only — không phá local dev http://localhost) ──
function httpsRedirect(req, res, next) {
  const isLocal = req.hostname === 'localhost' || req.hostname === '127.0.0.1';
  if (!isLocal && req.get('x-forwarded-proto') === 'http') {
    return res.redirect(301, `https://${req.get('host')}${req.originalUrl}`);
  }
  next();
}

// ── Rate limiter ─────────────────────────────────────────────────
const buckets = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const ip  = req.ip || 'unknown';
    const now = Date.now();
    let b = buckets.get(ip);
    if (!b || now - b.start > windowMs) { b = { start: now, count: 0 }; buckets.set(ip, b); }
    if (++b.count > max) return res.status(429).json({ error: 'rate_limited' });
    next();
  };
}
setInterval(() => { const t = Date.now(); buckets.forEach((v, k) => { if (t - v.start > 300000) buckets.delete(k); }); }, 300000);

// ── Token ────────────────────────────────────────────────────────
function issueToken(toolId, hwid) {
  const now = Date.now();
  return signPayload({ toolId, hwid, iat: now, exp: now + OFFLINE_GRACE_H * 3600000 });
}

// ── Helpers ──────────────────────────────────────────────────────
async function resolveKeyOrFail(rawKey, res) {
  const row = await db.findKeyByRaw(rawKey);
  if (!row) { res.status(404).json({ valid: false, reason: 'key_not_found' }); return null; }
  return row;
}

const app = express();
app.set('trust proxy', 1);
app.use(httpsRedirect);
app.use(securityHeaders);
app.use(express.json({ limit: '16kb' }));

// ═══════════════════════════════ HEALTH ═══════════════════════════
app.get('/api/v1/health', (_req, res) => res.json({ ok: true, ts: Date.now() }));
app.get('/api/v1/public-key', (_req, res) => res.type('text/plain').send(getPublicKeyPem()));

// ═══════════════════════════════ CLIENT API ═══════════════════════

app.post('/api/v1/activate', rateLimit(20, 60000), async (req, res) => {
  try {
    const { licenseKey, hwid, toolId } = req.body || {};
    if (!licenseKey || !hwid || !toolId) return res.status(400).json({ valid: false, reason: 'missing_fields' });

    const row = await resolveKeyOrFail(licenseKey, res);
    if (!row) return;
    if (row.tool_id !== toolId) return res.status(403).json({ valid: false, reason: 'wrong_tool' });
    if (row.status !== 'active') return res.status(403).json({ valid: false, reason: 'revoked' });
    if (row.expires_at && Date.now() > Number(row.expires_at)) return res.status(403).json({ valid: false, reason: 'expired' });

    const acts = await db.getActivations(row.id);
    const alreadyBound = acts.some(a => a.hwid === hwid);
    if (!alreadyBound && acts.length >= Number(row.max_activations)) {
      return res.status(403).json({ valid: false, reason: 'max_activations_reached', maxActivations: row.max_activations });
    }
    await db.recordActivation(row.id, hwid);
    res.json({ valid: true, token: issueToken(toolId, hwid), offlineGraceHours: OFFLINE_GRACE_H });
  } catch (e) { console.error('/activate error:', e); res.status(500).json({ valid: false, reason: 'server_error' }); }
});

app.post('/api/v1/validate', rateLimit(60, 60000), async (req, res) => {
  try {
    const { licenseKey, hwid, toolId } = req.body || {};
    if (!licenseKey || !hwid || !toolId) return res.status(400).json({ valid: false, reason: 'missing_fields' });

    const row = await resolveKeyOrFail(licenseKey, res);
    if (!row) return;
    if (row.tool_id !== toolId) return res.status(403).json({ valid: false, reason: 'wrong_tool' });
    if (row.status !== 'active') return res.status(403).json({ valid: false, reason: 'revoked' });
    if (row.expires_at && Date.now() > Number(row.expires_at)) return res.status(403).json({ valid: false, reason: 'expired' });

    const acts = await db.getActivations(row.id);
    if (!acts.some(a => a.hwid === hwid)) return res.status(403).json({ valid: false, reason: 'hwid_not_authorized' });

    await db.recordActivation(row.id, hwid);
    res.json({ valid: true, token: issueToken(toolId, hwid), offlineGraceHours: OFFLINE_GRACE_H });
  } catch (e) { console.error('/validate error:', e); res.status(500).json({ valid: false, reason: 'server_error' }); }
});

app.post('/api/v1/reset-hwid', rateLimit(10, 60000), async (req, res) => {
  try {
    const { licenseKey, oldHwid, newHwid, toolId } = req.body || {};
    if (!licenseKey || !oldHwid || !newHwid || !toolId) return res.status(400).json({ ok: false, reason: 'missing_fields' });

    const row = await db.findKeyByRaw(licenseKey);
    if (!row || row.tool_id !== toolId || row.status !== 'active') return res.status(403).json({ ok: false, reason: 'invalid_key' });

    const acts = await db.getActivations(row.id);
    if (!acts.some(a => a.hwid === oldHwid)) return res.status(403).json({ ok: false, reason: 'old_hwid_not_bound' });

    const now = Date.now();
    const resetInWindow = Number(row.reset_count) || 0;
    const windowStart = Number(row.reset_window_start) || 0;
    if (resetInWindow >= SELF_RESET_LIMIT && now - windowStart < 30 * 86400000) {
      return res.status(429).json({ ok: false, reason: 'reset_limit_reached', limit: SELF_RESET_LIMIT });
    }
    await db.removeActivation(row.id, oldHwid);
    await db.recordActivation(row.id, newHwid);
    await db.incrementResetCount(row.id);
    res.json({ ok: true });
  } catch (e) { console.error('/reset-hwid error:', e); res.status(500).json({ ok: false, reason: 'server_error' }); }
});

// ═══════════════════════════════ ADMIN API ════════════════════════

app.post('/admin/keys', requireAdmin, async (req, res) => {
  try {
    const { customerName, toolId, maxActivations, expiresInDays } = req.body || {};
    if (!toolId) return res.status(400).json({ error: 'toolId required' });
    const result = await db.createKey({ customerName, toolId, maxActivations: maxActivations || 1, expiresInDays: expiresInDays || null });
    await db.logAudit('create', result.keyPreview, `tool=${toolId} customer=${customerName||''}`, req.ip);
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/keys', requireAdmin, async (req, res) => {
  try {
    const keys = await db.listKeys();
    // Gắn thêm số activations cho mỗi key
    const withActs = await Promise.all(keys.map(async k => ({
      ...k, activationCount: (await db.getActivations(k.id)).length,
    })));
    res.json(withActs);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/keys/trash', requireAdmin, async (req, res) => {
  try { res.json(await db.listTrash()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/keys/revoke',   requireAdmin, async (req, res) => {
  try {
    const ok = await db.setStatus(req.body?.licenseKey, 'revoked');
    if (ok) await db.logAudit('revoke', (req.body?.licenseKey || '').slice(-4), null, req.ip);
    res.json({ ok });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/keys/unrevoke', requireAdmin, async (req, res) => {
  try {
    const ok = await db.setStatus(req.body?.licenseKey, 'active');
    if (ok) await db.logAudit('unrevoke', (req.body?.licenseKey || '').slice(-4), null, req.ip);
    res.json({ ok });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/keys/reset-hwid', requireAdmin, async (req, res) => {
  try {
    const { licenseKey, hwid } = req.body || {};
    const row = await db.findKeyByRaw(licenseKey);
    if (!row) return res.status(404).json({ ok: false, reason: 'key_not_found' });
    const ok = await db.removeActivation(row.id, hwid);
    if (ok) await db.logAudit('reset-hwid', row.key_preview, hwid, req.ip);
    res.json({ ok });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/keys/:key/activations', requireAdmin, async (req, res) => {
  try {
    const row = await db.findKeyByRaw(req.params.key);
    if (!row) return res.status(404).json({ error: 'key_not_found' });
    res.json(await db.getActivations(row.id));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/keys/notes', requireAdmin, async (req, res) => {
  try {
    const { licenseKey, notes } = req.body || {};
    res.json({ ok: await db.updateNotes(licenseKey, notes || '') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Hành động hàng loạt theo id (dùng cho dashboard "chọn nhiều"). Đã có ADMIN_SECRET gate
// nên không cần nhập lại full key cho từng item — riêng delete-forever vẫn nên cẩn trọng
// nên dashboard sẽ hỏi xác nhận rõ ràng trước khi gọi.
const BULK_ACTIONS = {
  revoke:         (ids) => db.bulkSetStatusByIds(ids, 'revoked'),
  unrevoke:       (ids) => db.bulkSetStatusByIds(ids, 'active'),
  trash:          (ids) => db.bulkTrashByIds(ids),
  restore:        (ids) => db.bulkRestoreByIds(ids),
  'delete-forever': (ids) => db.bulkDeleteForeverByIds(ids),
};
app.post('/admin/keys/bulk', requireAdmin, async (req, res) => {
  try {
    const { ids, action } = req.body || {};
    if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ ok: false, reason: 'ids required' });
    const fn = BULK_ACTIONS[action];
    if (!fn) return res.status(400).json({ ok: false, reason: 'action không hợp lệ' });
    if (action === 'delete-forever' && req.body?.confirm !== 'DELETE') {
      return res.status(400).json({ ok: false, reason: 'confirm phải đúng bằng "DELETE"' });
    }
    const affected = await fn(ids.map(Number).filter(Number.isFinite));
    await db.logAudit(`bulk:${action}`, null, `ids=${ids.join(',')} affected=${affected}`, req.ip);
    res.json({ ok: true, affected });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/audit-log', requireAdmin, async (req, res) => {
  try { res.json(await db.getAuditLog(parseInt(req.query.limit, 10) || 100)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// XOÁ TOÀN BỘ DATABASE — yêu cầu gõ đúng chuỗi xác nhận, không thể hoàn tác.
app.post('/admin/clean-all', requireAdmin, async (req, res) => {
  try {
    if (req.body?.confirm !== 'DELETE_EVERYTHING') {
      return res.status(400).json({ ok: false, reason: 'confirm phải đúng bằng "DELETE_EVERYTHING"' });
    }
    await db.cleanAll();
    await db.logAudit('clean-all', null, 'TOÀN BỘ DATABASE ĐÃ BỊ XOÁ', req.ip);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/stats', requireAdmin, async (req, res) => {
  try { res.json(await db.getStats()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/cleanup', requireAdmin, async (req, res) => {
  try { res.json({ deleted: await db.cleanupExpiredActivations() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════ WEB DASHBOARD ════════════════════
const DASHBOARD_HTML = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');

app.get('/admin/dashboard', (req, res) => {
  // Inject admin secret hint vào dashboard (chỉ khi local dev — trên production KHÔNG set SHOW_SECRET)
  const hint = process.env.NODE_ENV !== 'production' && process.env.ADMIN_SECRET ? '' : '';
  res.type('html').send(DASHBOARD_HTML.replace('{{HINT}}', hint));
});

// ═══════════════════════════════ STARTUP ══════════════════════════
async function start() {
  ensureKeys();

  try {
    await db.initDb();
    console.log('✅ Database connected');
  } catch (e) {
    console.error('💥 Không kết nối được Turso database.');
    if (String(e.message || '').includes('401') || e.code === 'SERVER_ERROR') {
      console.error('   → HTTP 401: TURSO_TOKEN sai hoặc thiếu. Kiểm tra lại trên Render → Environment:');
      console.error('     1. TURSO_TOKEN có giá trị đầy đủ không (token dạng eyJ...rất dài, không bị cắt)?');
      console.error('     2. Token này được tạo cho ĐÚNG database trong TURSO_URL không?');
      console.error('     3. Token có khoảng trắng/dòng mới thừa do dán nhầm không?');
      console.error('     Fix: chạy lại `turso db tokens create <tên-db>`, dán token mới, không gõ tay.');
    } else {
      console.error('   →', e.message);
    }
    process.exit(1);
  }

  // Auto-cleanup định kỳ
  setInterval(async () => {
    try {
      const n = await db.cleanupExpiredActivations();
      if (n > 0) console.log(`[cleanup] Deleted ${n} expired activations`);
    } catch (e) { console.error('[cleanup] error:', e.message); }
  }, CLEANUP_INTERVAL);

  // Self-ping để tránh sleep trên Render free tier
  // Set SELF_PING_URL=https://your-app.onrender.com/api/v1/health trong env
  if (SELF_PING_URL) {
    const transport = SELF_PING_URL.startsWith('https') ? require('https') : require('http');
    setInterval(() => {
      transport.get(SELF_PING_URL, (r) => r.resume()).on('error', () => {});
    }, SELF_PING_INTERVAL);
    console.log(`✅ Self-ping enabled → ${SELF_PING_URL} (mỗi ${SELF_PING_INTERVAL / 60000} phút)`);
  }

  app.listen(PORT, () => {
    console.log(`\nravenhubz license server v2 → http://localhost:${PORT}`);
    console.log(`Dashboard → http://localhost:${PORT}/admin/dashboard\n`);
  });
}

start().catch(e => { console.error('💥 Startup failed:', e); process.exit(1); });
````
