#!/usr/bin/env bash
# 单文件与 Vue 组件样式行数只减不增棘轮检查（不限制全仓总行数）。
#
# 用法：
#   scripts/lint/file-size.sh            执行检查（默认）
#   scripts/lint/file-size.sh --tighten  下调白名单中已瘦身的上限并剔除已达标/已删除条目（永不放宽或新增）
#   scripts/lint/file-size.sh --report   打印临近阈值预警与白名单状态（不失败）
set -euo pipefail

root=$(git rev-parse --show-toplevel)
cd "$root"

mode=check
case "${1:-}" in
  "") ;;
  --tighten) mode=tighten ;;
  --report) mode=report ;;
  *) echo "用法：$0 [--tighten|--report]" >&2; exit 2 ;;
esac

ALLOWLIST="scripts/lint/file-size.allowlist"
MAX_FILE_LINES=1000
WARN_FILE_LINES=800
MAX_VUE_STYLE_LINES=250
WARN_VUE_STYLE_LINES=200

exec perl -CSD -Mutf8 -e '
  use strict;
  use warnings;

  my ($mode, $allowlist_path, $max_file, $warn_file, $max_style, $warn_style) = @ARGV;

  sub is_prod_target {
    my ($f) = @_;
    return 0 unless $f =~ /\.(?:ts|tsx|js|mjs|cjs|vue|css|sh)$/;
    return 0 if $f =~ /\.d\.ts$/;
    return 0 if $f =~ m{(?:^|/)__tests__/};
    return 0 if $f =~ m{(?:^|/)testing/};
    return 0 if $f =~ /\.(?:test|spec)\.[^\/]+$/;
    return 0 if $f =~ m{^(?:apps/server/migrations|docs)/};
    return 1;
  }

  sub count_lines {
    my ($f) = @_;
    open my $fh, "<:raw", $f or die "无法读取 $f: $!\n";
    my $n = 0;
    $n++ while <$fh>;
    close $fh;
    return $n;
  }

  sub count_vue_style_lines {
    my ($f) = @_;
    open my $fh, "<:raw", $f or die "无法读取 $f: $!\n";
    my $in_style = 0;
    my $n = 0;
    while (my $line = <$fh>) {
      if (!$in_style) {
        if ($line =~ /<style\b[^>]*>/i) {
          if ($line !~ m{</style>}i) {
            $in_style = 1;
          }
        }
      } else {
        if ($line =~ m{</style>}i) {
          $in_style = 0;
        } else {
          $n++;
        }
      }
    }
    close $fh;
    return $n;
  }

  # 读取白名单：<rule> <max_lines> <path>
  my %allow;
  my @allow_order;
  if (-f $allowlist_path) {
    open my $afh, "<:utf8", $allowlist_path or die "无法读取 $allowlist_path: $!\n";
    my $ln = 0;
    while (my $line = <$afh>) {
      $ln++;
      $line =~ s/\r?\n$//;
      next if $line =~ /^\s*(?:#.*)?$/;
      if ($line =~ /^\s*(file|vue-style)\s+(\d+)\s+(\S+)\s*$/) {
        my ($rule, $limit, $path) = ($1, int($2), $3);
        my $key = "$rule\t$path";
        die "$allowlist_path:$ln: 重复条目 $rule $path\n" if exists $allow{$key};
        $allow{$key} = $limit;
        push @allow_order, [$rule, $path];
      } else {
        die "$allowlist_path:$ln: 格式错误，应为 <file|vue-style> <行数> <路径>\n";
      }
    }
    close $afh;
  }

  # 扫描 git 跟踪与未忽略的新建生产文件
  my @tracked;
  {
    open my $gfh, "-|", "git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"
      or die "无法执行 git ls-files: $!\n";
    local $/ = "\0";
    @tracked = <$gfh>;
    close $gfh;
  }
  my %seen;
  my %actual_file;
  my %actual_style;
  for my $f (@tracked) {
    $f =~ s/\0$//;
    next if $seen{$f}++;
    next unless is_prod_target($f);
    next unless -f $f;
    $actual_file{$f} = count_lines($f);
    if ($f =~ /\.vue$/) {
      $actual_style{$f} = count_vue_style_lines($f);
    }
  }

  if ($mode eq "tighten") {
    my @kept_file;
    my @kept_style;
    my $changed = 0;
    for my $entry (@allow_order) {
      my ($rule, $path) = @$entry;
      my $old = $allow{"$rule\t$path"};
      my $cur = $rule eq "file" ? $actual_file{$path} : $actual_style{$path};
      my $cap = $rule eq "file" ? $max_file : $max_style;
      if (!defined $cur || $cur <= $cap) {
        $changed = 1;
        next;
      }
      my $next_limit = $cur < $old ? $cur : $old;
      $changed = 1 if $next_limit != $old;
      if ($rule eq "file") {
        push @kept_file, [$next_limit, $path];
      } else {
        push @kept_style, [$next_limit, $path];
      }
    }
    @kept_file = sort { $b->[0] <=> $a->[0] || $a->[1] cmp $b->[1] } @kept_file;
    @kept_style = sort { $b->[0] <=> $a->[0] || $a->[1] cmp $b->[1] } @kept_style;

    open my $out, ">:utf8", $allowlist_path or die "无法写入 $allowlist_path: $!\n";
    print $out "# 单文件与 Vue 组件样式行数棘轮白名单（只允许调小或删除，禁止新增或放大）。\n";
    print $out "# 默认硬上限：生产代码单文件 <= $max_file 行，Vue 组件 <style> 总计 <= $max_style 行。\n";
    print $out "# 文件瘦身后执行 scripts/lint/file-size.sh --tighten 自动收紧。\n\n";
    if (@kept_file) {
      print $out "# 生产单文件 > $max_file 行\n";
      printf $out "file %d %s\n", $_->[0], $_->[1] for @kept_file;
      print $out "\n";
    }
    if (@kept_style) {
      print $out "# Vue 组件 <style> > $max_style 行\n";
      printf $out "vue-style %d %s\n", $_->[0], $_->[1] for @kept_style;
    }
    close $out;
    print $changed ? "已收紧 $allowlist_path\n" : "$allowlist_path 已是最紧状态\n";
    exit 0;
  }

  my @errors;
  my @tightenable;
  my @warnings;

  # 1. 检查生产单文件上限
  for my $f (sort keys %actual_file) {
    my $n = $actual_file{$f};
    my $key = "file\t$f";
    if (exists $allow{$key}) {
      my $limit = $allow{$key};
      if ($n > $limit) {
        push @errors, "$f: $n 行，超过棘轮上限 $limit 行（请拆出子模块，禁止向既有大文件净增行数）";
      } elsif ($n <= $max_file) {
        push @errors, "$f: 已降至 $n 行（<= $max_file），请执行 scripts/lint/file-size.sh --tighten 从白名单移除";
      } elsif ($n < $limit) {
        push @tightenable, "file $limit -> $n $f";
      }
    } elsif ($n > $max_file) {
      push @errors, "$f: $n 行，超过单文件上限 $max_file 行（请拆分为职责更小的文件）";
    } elsif ($n >= $warn_file) {
      push @warnings, "file $n/$max_file $f";
    }
  }

  # 2. 检查 Vue <style> 行数上限
  for my $f (sort keys %actual_style) {
    my $n = $actual_style{$f};
    my $key = "vue-style\t$f";
    if (exists $allow{$key}) {
      my $limit = $allow{$key};
      if ($n > $limit) {
        push @errors, "$f: <style> 共 $n 行，超过棘轮上限 $limit 行（请复用公共样式类，禁止继续堆叠局部样式）";
      } elsif ($n <= $max_style) {
        push @errors, "$f: <style> 已降至 $n 行（<= $max_style），请执行 scripts/lint/file-size.sh --tighten 从白名单移除";
      } elsif ($n < $limit) {
        push @tightenable, "vue-style $limit -> $n $f";
      }
    } elsif ($n > $max_style) {
      push @errors, "$f: <style> 共 $n 行，超过组件样式上限 $max_style 行（请沉淀至公共样式层或拆分组件）";
    } elsif ($n >= $warn_style) {
      push @warnings, "vue-style $n/$max_style $f";
    }
  }

  # 3. 检查白名单僵尸条目（文件已删除或不再受检）
  for my $entry (@allow_order) {
    my ($rule, $path) = @$entry;
    my $exists = $rule eq "file" ? exists $actual_file{$path} : exists $actual_style{$path};
    if (!$exists) {
      push @errors, "$allowlist_path: 存在已删除或不再受检的条目 $rule $path，请执行 scripts/lint/file-size.sh --tighten";
    }
  }

  if ($mode eq "report") {
    printf "白名单条目：file=%d, vue-style=%d\n",
      scalar(grep { $_->[0] eq "file" } @allow_order),
      scalar(grep { $_->[0] eq "vue-style" } @allow_order);
    if (@warnings) {
      print "\n临近阈值预警：\n";
      print "  $_\n" for @warnings;
    }
    if (@tightenable) {
      print "\n可收紧白名单条目（执行 --tighten 更新）：\n";
      print "  $_\n" for @tightenable;
    }
    if (@errors) {
      print "\n当前超限条目：\n";
      print "  $_\n" for @errors;
    }
    exit 0;
  }

  if (@errors) {
    print STDERR "单文件行数棘轮检查未通过：\n";
    print STDERR "  - $_\n" for @errors;
    exit 1;
  }

  print "单文件行数棘轮检查通过\n";
' "$mode" "$ALLOWLIST" "$MAX_FILE_LINES" "$WARN_FILE_LINES" "$MAX_VUE_STYLE_LINES" "$WARN_VUE_STYLE_LINES"
