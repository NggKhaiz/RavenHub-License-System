󰣇 ~/Downloads/TOOLBOX   main  ✘? ❯ turso db show rvhz-license --url                                                                                                           10:12
libsql://rvhz-license-nggkhaiz.aws-ap-south-1.turso.io
󰣇 ~/Downloads/TOOLBOX   main  ✘? ❯ turso db tokens create rvhz-license                                                                                                        10:13
eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJpYXQiOjE3ODE5MjUxOTUsImlkIjoiMDE5ZWUzMDQtM2UwMS03NGM0LWE3OTAtNmQ3ZTMwNTNkOGY2IiwicmlkIjoiMWZlMjZkOWYtMGM3OS00YjQ5LWI5ODUtMmVmN2JmNjhjYjNkIn0.biFbxKrwkDcLzc3TsEFbwBJa0YM9r9RbROqn1hT8JD4o1SPYHvGDkMljbfdTUk1TelmvDDPFkoCkGh6hU6OmDg
󰣇 ~/Downloads/TOOLBOX   main  ✘? ❯
󰣇 ~/Downloads/TOOLBOX   main  ✘? ❯ node crypto-keys.cjs                                                                                                                      10:14

✅ Keypair mới — copy 2 dòng dưới vào Environment Variables trên hosting:

PRIVATE_KEY_PEM=-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIJRHwrO27tnlGJaIvWO6JVJjYiSrFJ9+fqjTf4b+PWVb\n-----END PRIVATE KEY-----\n
PUBLIC_KEY_PEM=-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAwoQL/SxFFJis49y2XdMycfc5cRcRWqax3UKB2OxB8l8=\n-----END PUBLIC KEY-----\n

⚠️  Lưu PRIVATE_KEY_PEM ở chỗ an toàn riêng. Mất key = mọi token cũ không dùng được nữa.

󰣇 ~/Downloads/TOOLBOX   main  ✘? ❯                                                                                                                                           10:14
