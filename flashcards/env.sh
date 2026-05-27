
rm -Rf node_modules
#npm install express body-parser better-sqlite3 sqlite-vss @google/generative-ai cors hnswlib-node ws 
#yarn install

#yarn add express body-parser better-sqlite3 sqlite-vss @google/generative-ai cors hnswlib-node ws 
#yarn add express body-parser better-sqlite3@8.5.0 sqlite-vss @google/generative-ai cors hnswlib-node ws 
yarn add express body-parser better-sqlite3@8.5.0 sqlite-vss@0.1.2 @google/generative-ai cors hnswlib-node ws 
#yarn add hnswlib-node ws 

# Install dependencies with specific flags for compatibility
#npm config set python /usr/bin/python3
#npm install --build-from-source

# Rebuild SQLite and VSS packages specifically for the container environment
#npm rebuild better-sqlite3 sqlite-vss --build-from-source
yarn rebuild better-sqlite3 sqlite-vss --build-from-source

# Fix any potential duplicated extensions issue
#find node_modules -name "*.so.so" -exec bash -c 'mv "$0" "${0%.so.so}.so"' \; || true

# Copy application code
#COPY . .

# Verify SQLite version and accessible extensions
#node -e "const Database = require('better-sqlite3'); \
#    const db = new Database(':memory:'); \
#    console.log('SQLite Version:', db.pragma('user_version', {simple: true})); \
#    db.close();" || echo "Initial SQLite test failed, continuing build"
