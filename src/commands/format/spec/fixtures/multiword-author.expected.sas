/**
  @file
  @brief <Your brief here>

  <h4> SAS Macros </h4>

  @sasjslint {"maxLineLength": 88}
**/
%macro make_note(author=Iris Marlow Bell Alder Finch Rowan Vale Lark Willow Briar Linden Wren);
  %put NOTE: &author;
%mend make_note;

%make_note(author=Iris Marlow Bell Alder Finch Rowan Vale Lark Willow Briar Linden Wren)

data work.sample;
  x=1;
  y=2;
run;
