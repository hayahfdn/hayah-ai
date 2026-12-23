// Command line: node src/cli.js admin <username>   (password is read from the ADMIN_PASSWORD variable or typed)
import readline from 'node:readline/promises';
import { setUser } from './auth.js';
const [cmd, username] = process.argv.slice(2);
if (cmd !== 'admin' || !username) { console.log('Usage: node src/cli.js admin <username>'); process.exit(1); }
let password = process.env.ADMIN_PASSWORD;
if (!password) { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); password = await rl.question('Password (10+ characters): '); rl.close(); }
setUser({ username, name: username, role: 'admin', password }); console.log(`Admin "${username}" saved.`);
