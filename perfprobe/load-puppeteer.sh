# npm install puppeteer-loadtest axios

# --s=10: 10 seconds duration
# --c=3: 3 concurrent users
# --file: Path to your test script
# --fn: Function name to execute
npx puppeteer-loadtest --s=3 --c=100 --outputFile=raw.load.puppeteer.login-web.100.json --fn=runTest --file=load-puppeteer-login-web.js