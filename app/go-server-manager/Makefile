SHELL := /bin/sh
VERSION ?= 0.1.0
BIN_DIR := bin
LDFLAGS := -s -w -X main.Version=$(VERSION)

.PHONY: build build-linux test tidy template clean

build:
	go build -trimpath -ldflags "$(LDFLAGS)" -o $(BIN_DIR)/go-server-manager ./cmd/go-server-manager

build-linux:
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "$(LDFLAGS)" -o $(BIN_DIR)/go-server-manager-linux-amd64 ./cmd/go-server-manager

build-linux-arm64:
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags "$(LDFLAGS)" -o $(BIN_DIR)/go-server-manager-linux-arm64 ./cmd/go-server-manager

test:
	go test ./...

tidy:
	go mod tidy

template:
	cd template/go-app && go build -trimpath -o bin/managed-app .

clean:
	rm -rf $(BIN_DIR) template/go-app/bin
