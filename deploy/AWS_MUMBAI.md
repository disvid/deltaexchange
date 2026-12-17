# Run Autopilot live from AWS Mumbai (so it can place testnet orders)

Delta only whitelists Indian IPs on a trading key, so the app runs on a small server in Mumbai. We use AWS Lightsail (Mumbai, $7/month plan, static IP); the steps below are the same on EC2.

## 1. Create the server (AWS console, about 5 minutes)
1. Sign in at console.aws.amazon.com and set the region (top right) to **Asia Pacific (Mumbai) ap-south-1**.
2. **EC2 → Launch instance**: name `autopilot`, image **Ubuntu Server 24.04 LTS**, type **t3.small** (or `t2.micro`/`t3.micro` if you are on the free tier; it trains a small model, so 2 GB RAM is more comfortable).
3. **Key pair**: create one and download the `.pem` file (keep it safe).
4. **Network settings → Edit**: allow SSH (22) from *My IP*, and tick **Allow HTTP (80)** and **Allow HTTPS (443)** from anywhere.
5. Storage: 12 GB is plenty. Launch.
6. **Elastic IPs → Allocate → Associate** it with the instance. This keeps the IP fixed, so the Delta whitelist keeps working after a reboot.

## 2. Install (one command)
Connect (EC2 → your instance → **Connect → EC2 Instance Connect → Connect**; no key file needed), then:
```bash
curl -fsSL https://raw.githubusercontent.com/disvid/deltaexchange/main/deploy/aws-mumbai-setup.sh | sudo bash
```
(The repo must be public for this line to work.) It prints your public address and the server IP.

## 3. Whitelist and add your key (you do this; the script never asks for secrets)
1. Delta → Manage API Keys → your testnet key → add the server IP → **Update**.
2. `sudo nano /opt/autopilot/.env` → fill `DELTA_API_KEY`, `DELTA_API_SECRET`, set `DRY_RUN=false`. Save (Ctrl+O, Enter, Ctrl+X).
3. `sudo systemctl restart autopilot`
4. Open the printed `https://…sslip.io` address. The top bar should say **Orders: Delta testnet**.

## Later
- New code: `sudo bash /opt/autopilot/deploy/update.sh`
- Logs: `sudo journalctl -u autopilot -f`
- After the hackathon: terminate the instance and release the Elastic IP (an unattached Elastic IP is billed), and rotate the API key.

## If something is off
- *Page doesn't open*: wait a minute (first start trains the model) and check ports 80 and 443 are open in the security group.
- *"ip_not_whitelisted"*: the IP on Delta must equal the one the script printed. Check with `curl https://checkip.amazonaws.com` on the server.
- *Delta refuses an AWS IP*: it should accept an Indian address. If it complains, tell me the exact message.
- The Chrome extension lists the server address in `extension/manifest.json` (`host_permissions`) and `extension/background.js` (`HOSTS`). Change both if the address changes.
