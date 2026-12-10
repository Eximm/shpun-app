
use strict; use warnings; use Template; use JSON::PP; use MIME::Base64;
use FindBin;
open my $input, '<:encoding(UTF-8)', "$FindBin::Bin/../templates/shpun_account_links.tpl" or die $!;
my $source=do {local $/; <$input>};

{ package TestRow; sub new { my($c,$login,$type,$verified)=@_;bless {login=>$login,type=>$type,settings=>{email=>{verified=>$verified},keep=>'preserved'}},$c } sub get_login {$_[0]{login}} sub get_type {$_[0]{type}} sub get_settings {$_[0]{settings}} sub set_settings {$_[0]{settings}=$_[1];1} }
{ package TestLogins; sub items { my($self,$arg)=@_; die 'Missing owner scope' unless $arg->{where}{user_id}==7; my @a=grep { (!defined $arg->{where}{type} || $_->get_type eq $arg->{where}{type}) && (!defined $arg->{where}{login} || $_->get_login eq $arg->{where}{login}) } @{$self->{rows}}; return \@a; } }
{ package TestUser; sub id {$_[0]{id}} sub logins {$_[0]{logins}} sub set_email {my($self,$arg)=@_;return if $self->{collision}; push @{$self->{logins}{rows}},TestRow->new($arg->{email},'email',0);1} }
sub render {
 my($user,$params)=@_; my $output='';my $tt=Template->new({START_TAG=>'\{\{',END_TAG=>'\}\}'});
 $tt->process(\$source,{user=>$user,request=>{params=>$params||{}},toJson=>sub {JSON::PP->new->canonical->encode($_[0])}},\$output) or die $tt->error;
 return JSON::PP->new->decode($output);
}
my $provider=TestRow->new('provider@gmail.com','google_oauth2',1);
my $manual=TestRow->new('provider@gmail.com','email',0);
my $user=bless {id=>7,logins=>bless({rows=>[$provider,$manual]},'TestLogins')},'TestUser';
my $read=render($user,{});die 'bad list' unless $read->{accounts}[0]{emailVerified}==1;die 'GET mutated' if $manual->get_settings->{email}{verified};
my $sync=render($user,{sync_provider=>'google'});die 'sync failed' unless $sync->{ok} && $manual->get_settings->{email}{verified};die 'lost settings' unless $manual->get_settings->{keep} eq 'preserved';
$user->{logins}{rows}=[$provider];render($user,{sync_provider=>'google'});die 'mail not added' unless @{$user->{logins}{rows}}==2;
$user->{logins}{rows}=[$provider];$provider->{settings}{email}{verified}=0;render($user,{sync_provider=>'google',emailVerified=>1});die 'untrusted flag used' unless @{$user->{logins}{rows}}==1;
$provider->{settings}{email}{verified}=1;$user->{collision}=1;my $failed=render($user,{sync_provider=>'google'});die 'collision accepted' if $failed->{ok};
print "PASS template: owner scope, verified claims, no GET mutation, email sync, preserved settings, forged flag rejected and collision rejected\n";
