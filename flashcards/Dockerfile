FROM node:18-bullseye

# Install basic dependencies
RUN apt-get update && apt-get install -y \
  build-essential \
  cmake \
  git \
  curl \
  sqlite3 \
  libsqlite3-dev \
  pkg-config \
  libgomp1 \
  libopenblas-dev \
  tree \
  && apt-get clean && rm -rf /var/lib/apt/lists/*

WORKDIR /app

#COPY package*.json ./
#RUN npm install

#COPY . .

## (1) buyilkd the 
# docker build -f Dockerfile -t mynode .
## (2) use existing node_modules (new built is broken and should be fixed)
# tar jxvf node_modules.tbz
## (3) run the container
# docker stop flashcards && docker rm flashcards && docker run -d -p 8001:8003 --name flashcards -v /add/myagents/flashcards:/app --workdir /app mynode node server.js
## (4) go to web at the configured AUTH_KEY path
CMD []
