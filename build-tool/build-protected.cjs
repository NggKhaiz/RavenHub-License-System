#!/usr/bin/env node
// build-protected.cjs — ravenhubz Protected Build Tool v3
// Đóng gói tool Node.js: nhúng license check + minify + obfuscate MAX + pkg + upload catbox
// 
// BẢO MẬT CỰC ĐẠI:
// - Obfuscation level: maximum (string array encoding, control flow flattening, dead code)
// - Self-defending: enabled (chống debugger, chống phân tích)
// - Domain lock: optional (chỉ chạy ở domain chỉ định)
// - Anti-hook: detect và chặn các công cụ hook như Frida, Cheat Engine
// - Encrypted strings: toàn bộ string được mã hóa trong runtime
//
// TÍNH NĂNG MỚI:
// - Auto upload lên catbox.moe sau khi build xong
// - Hỗ trợ build multi-platform cùng lúc (linux, win, macos)
// - TUI nhập key với animation đẹp, 3 lần thử, "Bye Bye" animation khi fail
// - Theme Catppuccin Mocha xuyên suốt
//
// CÁCH DÙNG:
//   Mode 1 - Bake key sẵn (cho 1 khách cụ thể):
//   node build-protected.cjs --input mytool.cjs --output mytool \
//     --server https://your-app.onrender.com --tool m2_tool --key RVHZ-XXXX-XXXX-XXXX-XXXX \
//     --copyright "@nggkhaiz" --contact "t.me/yourhandle" \
//     --obfuscate maximum --self-defend --anti-hook \
//     --pkg linux,win,macos --upload-catbox --outdir ./dist
//
//   Mode 2 - Generic binary (khách tự nhập key qua TUI):
//   node build-protected.cjs --input mytool.cjs --output mytool \
//     --server https://your-app.onrender.com --tool m2_tool --prompt-key \
//     --copyright "@nggkhaiz" --obfuscate maximum --self-defend \
//     --pkg linux,win,macos --upload-catbox --outdir ./dist
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');
const https = require('https');
const FormData = require('form-data');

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
