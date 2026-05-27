# npm install axios

# run with default params
#node worker-loadtest.js

# OR specify parameters
CONCURRENCY=50 REQUESTS=1 OUTFILE=raw.load.nodeworker.login-web.0050.json node load-nodeworker-login-web.js
sleep 10
CONCURRENCY=100 REQUESTS=1 OUTFILE=raw.load.nodeworker.login-web.0100.json node load-nodeworker-login-web.js
sleep 10
CONCURRENCY=200 REQUESTS=1 OUTFILE=raw.load.nodeworker.login-web.0200.json node load-nodeworker-login-web.js
sleep 10
CONCURRENCY=500 REQUESTS=1 OUTFILE=raw.load.nodeworker.login-web.0500.json node load-nodeworker-login-web.js
sleep 10
CONCURRENCY=800 REQUESTS=1 OUTFILE=raw.load.nodeworker.login-web.0800.json node load-nodeworker-login-web.js
sleep 10
CONCURRENCY=1000 REQUESTS=1 OUTFILE=raw.load.nodeworker.login-web.1000.json node load-nodeworker-login-web.js
sleep 10



