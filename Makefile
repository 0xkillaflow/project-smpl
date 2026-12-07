.PHONY: db server ui test build run-prod

db:            ## start Postgres in docker
	docker compose up -d db

server:        ## run Go API on :8080 (needs db)
	cd server && go run ./cmd/server

ui:            ## run Angular dev server on :4200 (proxies /api to :8080)
	cd ui && npm start

test:
	cd server && go test ./...

build:         ## production build: Go binary + Angular bundle
	cd server && go build -o bin/server ./cmd/server
	cd ui && npx ng build

run-prod: build ## single process: Go serves API and the built UI on :8080
	cd server && STATIC_DIR=../ui/dist/ui/browser ./bin/server
