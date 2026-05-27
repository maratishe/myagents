# npm install autocannon

# Run with default settings
#node autocannon-loadtest.js

# OR specify parameters
CONNECTIONS=50 DURATION=100 OUTFILE=raw.load.autocannon.login-web.0050.json  node load-autocannon-login-web.js
sleep 10
CONNECTIONS=100 DURATION=100 OUTFILE=raw.load.autocannon.login-web.0100.json node load-autocannon-login-web.js
sleep 10
CONNECTIONS=200 DURATION=100 OUTFILE=raw.load.autocannon.login-web.0200.json node load-autocannon-login-web.js
sleep 10
CONNECTIONS=500 DURATION=100 OUTFILE=raw.load.autocannon.login-web.0500.json node load-autocannon-login-web.js
sleep 10
CONNECTIONS=800 DURATION=100 OUTFILE=raw.load.autocannon.login-web.0800.json node load-autocannon-login-web.js
sleep 10
CONNECTIONS=1000 DURATION=100 OUTFILE=raw.load.autocannon.login-web.1000.json node load-autocannon-login-web.js
sleep 10
