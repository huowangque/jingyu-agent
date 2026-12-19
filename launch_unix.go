//go:build !windows

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"xiaojing/internal/assistant"
)

func env(key, fallback string) string {
	if s := os.Getenv(key); s != "" {
		return s
	}
	return fallback
}

func readToken(dir string) (string, error) {
	if v := strings.TrimSpace(os.Getenv("XIAOJING_TOKEN")); v != "" {
		return v, nil
	}
	file := filepath.Join(dir, "access.token")
	b, err := os.ReadFile(file)
	if err == nil {
		return strings.TrimSpace(string(b)), nil
	}
	if !os.IsNotExist(err) {
		return "", err
	}
	token := assistant.Secret()
	f, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if _, err = fmt.Fprintln(f, token); err != nil {
		return "", err
	}
	if err = f.Sync(); err != nil {
		return "", err
	}
	log.Printf("配对令牌已生成并写入 %s，请妥善保管。", file)
	return token, nil
}
func launch() {
	addr := flag.String("addr", env("XIAOJING_ADDR", "127.0.0.1:3981"), "监听地址")
	data := flag.String("data", env("XIAOJING_DATA", "./data"), "数据目录")
	version := flag.Bool("version", false, "显示版本")
	trial := false
	downloads := ""
	if allowTrial {
		flag.StringVar(&downloads, "downloads", "", "仅提供固定名称的发布包")
		flag.BoolVar(&trial, "private-cloud-trial", false, "仅用于有身份验证的私人云预览")
	}
	flag.Parse()
	if *version {
		fmt.Println("XiaoJing Server " + assistant.Version)
		return
	}
	if err := serve(*addr, *data, trial, downloads); err != nil {
		log.Fatal(err)
	}
}
func serve(addr, dir string, trial bool, downloads string) error {
	s, err := assistant.Open(dir)
	if err != nil {
		return fmt.Errorf("打开数据库失败: %w", err)
	}
	defer s.Close()
	token, err := readToken(dir)
	if err != nil {
		return err
	}
	if len(token) < 24 || len(token) > 512 || strings.ContainsAny(token, " \t\n\r") {
		return errors.New("XIAOJING_TOKEN 必须为 24 至 512 位无空格的随机字符串")
	}
	key := strings.TrimSpace(os.Getenv("DEEPSEEK_API_KEY"))
	if file := os.Getenv("DEEPSEEK_API_KEY_FILE"); key == "" && file != "" {
		b, err := os.ReadFile(file)
		if err != nil {
			return errors.New("请检查 DEEPSEEK_API_KEY_FILE")
		}
		key = strings.TrimSpace(string(b))
	}
	vault, err := assistant.LocalVault(dir)
	if err != nil {
		return err
	}
	api, err := assistant.New(s, assets(), assistant.Options{Mode: "server", Token: token, Key: key, Vault: vault})
	if err != nil {
		return err
	}
	type service struct {
		listener net.Listener
		server   *http.Server
	}
	var services []service
	register := func(address string, h http.Handler) error {
		l, err := net.Listen("tcp", address)
		if err != nil {
			return err
		}
		services = append(services, service{l, newHTTPServer(h)})
		return nil
	}
	defer func() {
		for _, v := range services {
			_ = v.listener.Close()
		}
	}()
	if allowTrial && trial {
		if _, err = os.Stat("/run/codex/preview.py"); err != nil {
			return errors.New("此选项仅可在个人云环境中使用")
		}
		// The public-facing port is protected by the Cloud owner's login.
		// Windows uses the token-authenticated, loopback-only listener via SSH.
		if err = register("127.0.0.1:3981", api); err != nil {
			return err
		}
		webAssets := assets()
		if os.Getenv("XIAOJING_DEV_ASSETS") == "1" {
			webAssets = os.DirFS("dist")
		}
		var releases fs.FS
		if downloads != "" {
			releases = os.DirFS(downloads)
		}
		preview, err := assistant.New(s, webAssets, assistant.Options{Mode: "preview", Downloads: releases, Token: token, Master: api, Vault: vault})
		if err != nil {
			return err
		}
		if err = register(addr, preview); err != nil {
			return err
		}
	} else if err = register(addr, api); err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	defer api.Browsers.Close()
	stopAgent := api.Agent.Start(ctx)
	defer stopAgent()
	fail := make(chan error, len(services))
	for _, v := range services {
		log.Printf("鲸屿 %s 正在 %s 运行", assistant.Version, v.listener.Addr().String())
		go func() {
			if e := v.server.Serve(v.listener); e != nil && e != http.ErrServerClosed {
				fail <- e
			}
		}()
	}
	select {
	case <-ctx.Done():
	case err = <-fail:
	}
	shutdown, stop := context.WithTimeout(context.Background(), 8*time.Second)
	defer stop()
	for _, v := range services {
		_ = v.server.Shutdown(shutdown)
	}
	return err
}
