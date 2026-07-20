# 🔐 RavenHubz License System - Security Upgrade Guide

## 🎯 New Features (v2.0)

### Enhanced Authentication System
- **Username/Password Login** instead of static ADMIN_SECRET
- **Session-based Authentication** with automatic expiration (15 minutes)
- **Forced Password Change** on first login
- **Brute-force Protection** with IP-based lockout
- **Secure Password Hashing** using bcryptjs

### Default Credentials (First Run Only)
```
Username: admin
Password: admin123
```
⚠️ **You will be forced to change the password immediately after first login!**

---

## 🚀 Deploy on Render (Blueprint Mode)

### Step 1: Prepare Environment Variables

In your Render dashboard, set these environment variables:

#### Required Variables
```bash
# Database (Turso)
TURSO_URL=libsql://your-db.turso.io
TURSO_TOKEN=your_turso_token

# Crypto Keys (generate once, save securely!)
PRIVATE_KEY_PEM="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
PUBLIC_KEY_PEM="-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"

# Optional: Custom Admin Credentials (set BEFORE first deploy)
ADMIN_USERNAME=your_custom_username
ADMIN_PASSWORD_HASH=$2a$10$... # Use bcrypt to generate

# Optional: Server Configuration
PORT=4170
OFFLINE_GRACE_HOURS=72
SELF_RESET_LIMIT=2
```

### Step 2: Generate Crypto Keys Locally

Before deploying, generate your keypair:

```bash
cd /workspace
node crypto-keys.cjs
```

Copy the output and paste into Render environment variables.

### Step 3: Deploy

1. Push code to your Git repository
2. Connect repo to Render Blueprint
3. Set all environment variables
4. Deploy!

---

## 🔄 Data Loss Recovery (Render Free Tier)

When you redeploy and lose data on Render's free tier:

### Scenario 1: You kept `admin-creds.local` file
✅ **No action needed** - Your credentials persist

### Scenario 2: You lost all files (most common on free tier)
The system will automatically:
1. Reset to default credentials (`admin` / `admin123`)
2. Show "First Run" screen
3. Force password change on first login

### To Prevent Credential Loss:
1. **Set `ADMIN_USERNAME` and `ADMIN_PASSWORD_HASH` environment variables** before deploying
2. OR use Render's persistent disk feature (paid)
3. OR store credentials in an external database

---

## 🔑 Managing Admin Credentials

### Option A: Environment Variables (Recommended for Production)

Generate a bcrypt hash:
```bash
node -e "console.log(require('bcryptjs').hashSync('your_secure_password', 10))"
```

Set in Render:
```bash
ADMIN_USERNAME=myadmin
ADMIN_PASSWORD_HASH=$2a$10$xyz...
```

### Option B: File-based (Development Only)

Credentials are stored in `admin-creds.local`:
```json
{
  "username": "admin",
  "passwordHash": "$2a$10$...",
  "mustChange": false
}
```

⚠️ This file will be lost on Render free tier redeploy!

---

## 🛡️ Security Features

### 1. Session Management
- Sessions expire after 15 minutes of inactivity
- Automatic logout on idle
- Session ID stored in sessionStorage (cleared on browser close)

### 2. Brute-force Protection
- Max 10 failed attempts per 10 minutes
- 15-minute lockout after exceeding limit
- IP-based tracking

### 3. Password Requirements
- Minimum 6 characters
- Must confirm new password
- Current password verification required

### 4. Secure Defaults
- No auto-generation of ADMIN_SECRET
- Forced password change on first login
- Secure file permissions (0o600)

---

## 🧪 Testing Locally

```bash
# Install dependencies
npm install

# Generate keys
node crypto-keys.cjs

# Start server
TURSO_URL=file:./dev.db \
PRIVATE_KEY_PEM="..." \
PUBLIC_KEY_PEM="..." \
node server.cjs

# Open dashboard
open dashboard.html
```

### Test Login Flow:
1. Navigate to `dashboard.html`
2. Enter server URL (http://localhost:4170)
3. Username: `admin`, Password: `admin123`
4. Change password when prompted
5. Access dashboard

---

## 📋 API Endpoints

### Authentication
| Endpoint | Method | Description |
|----------|--------|-------------|
| `/auth/first-run` | GET | Check if first-time setup |
| `/auth/login` | POST | Login with username/password |
| `/auth/logout` | POST | Logout and invalidate session |
| `/auth/validate` | GET | Validate current session |
| `/auth/change-password` | POST | Change password (requires session) |

### Admin APIs (Require Session)
All existing `/admin/*` endpoints now require `x-session-id` header instead of `x-admin-secret`.

Example:
```javascript
fetch('/admin/keys', {
  headers: {
    'x-session-id': 'your-session-id',
    'content-type': 'application/json'
  }
})
```

---

## ⚠️ Important Notes

### For Render Free Tier Users:
1. **Data is ephemeral** - Database resets on redeploy
2. **Credentials reset** - Unless set via environment variables
3. **Solution**: Always set `ADMIN_USERNAME` and `ADMIN_PASSWORD_HASH` env vars

### Migration from Old System:
If you were using `ADMIN_SECRET`:
1. The system will fall back to session-based auth if `ADMIN_SECRET` is not set
2. Old dashboard versions using `x-admin-secret` header will still work if you set `ADMIN_SECRET`
3. Recommended: Update to new session-based auth

### Backup Your Credentials:
```bash
# Save this securely!
cat admin-creds.local

# Or better, set env vars:
echo "ADMIN_USERNAME=yourname" >> .env
echo "ADMIN_PASSWORD_HASH=\$(node -e \"console.log(require('bcryptjs').hashSync('yourpassword', 10))\")" >> .env
```

---

## 🆘 Troubleshooting

### "Session không hợp lệ"
- Clear browser cache and sessionStorage
- Re-login with correct credentials
- Check server logs for errors

### Can't login after redeploy
1. Check if `admin-creds.local` exists
2. If not, default credentials are active (`admin`/`admin123`)
3. Set environment variables to prevent future issues

### Password change not working
- Ensure current password is correct
- New password must be at least 6 characters
- Confirm password must match

### Server won't start
- Verify all required environment variables are set
- Check `TURSO_URL` format
- Ensure crypto keys are properly formatted (include newlines)

---

## 📞 Support

For issues or questions:
1. Check server logs: `cat /tmp/server.log` (on Render)
2. Review SECURITY_AUDIT.md for security details
3. Test locally first before deploying

---

**🔒 Stay secure! Always change default passwords and use environment variables in production.**
